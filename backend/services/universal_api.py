import json
import logging
import subprocess
import threading
import sys
from typing import List
from sqlalchemy.orm import Session
from backend.services.common import check_keywords_and_location, has_been_notified, node_excludes

logger = logging.getLogger(__name__)

def _stream_logs(stream, prefix=""):
    for line in iter(stream.readline, ''):
        line = line.strip()
        if line:
            logger.info(f"[{prefix}] {line}")


def _run_node_script(cmd, timeout=300, prefix=""):
    process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    
    stdout_chunks = []
    
    def stream_stderr():
        for line in iter(process.stderr.readline, ''):
            if line:
                logger.info(f"[{prefix}] {line.strip()}")
                
    def stream_stdout():
        for line in iter(process.stdout.readline, ''):
            if line:
                stdout_chunks.append(line)
                
    t_err = threading.Thread(target=stream_stderr)
    t_err.daemon = True
    t_err.start()
    
    t_out = threading.Thread(target=stream_stdout)
    t_out.daemon = True
    t_out.start()
    
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
        raise
        
    t_err.join()
    t_out.join()
    
    return process.returncode, "".join(stdout_chunks)


def process_universal_api(
    db: Session,
    target_or_user_id: any,
    target_or_keywords: any = None,
    keywords: List[str] = None,
    locations: List[str] = None,
    new_jobs: list = None,
    company_logs: list = None,
    filter_rules: dict = None
):
    if isinstance(target_or_user_id, dict):
        target = target_or_user_id
        pos_kws = target_or_keywords or []
        locs = keywords or []
        jobs_list = locations if locations is not None else []
        logs_list = new_jobs if new_jobs is not None else []
    else:
        target = target_or_keywords or {}
        pos_kws = keywords or []
        locs = locations or []
        jobs_list = new_jobs if new_jobs is not None else []
        logs_list = company_logs if company_logs is not None else []

    company = target.get("company", "Unknown")
    url = target.get("url")

    if not url and not target.get("api") and not target.get("provider"):
        logger.error(f"[{company}] url, api, or provider required for universal")
        logs_list.append({"company": company, "status": "FAILED", "jobs_found": 0, "message": "url, api, or provider required"})
        return

    # Load Level 1 title filter rules (positive + negative exclusions)
    if filter_rules is None:
        from backend.services.common import load_filter_rules
        filter_rules = load_filter_rules(db)
    
    pos_kws = filter_rules.get("positive") or pos_kws
    neg_kws = filter_rules.get("negative") or []

    # Build PortalEntry: `target` already carries whatever
    # explicit `provider`/`api`/vendor-config keys (e.g. `amazon: {...}`,
    # `ibm: {...}`) this company needs — passed through opaque to bridge.mjs.
    entry = {
        **target,
        "name": company,
        "careers_url": url or target.get("careers_url"),
        "keywords": pos_kws,
        "title_filter": {"positive": pos_kws, "negative": node_excludes(neg_kws)},
    }

    try:
        returncode, stdout_data = _run_node_script(["node", "sources/bridge.mjs", json.dumps(entry)], timeout=300, prefix=company)

        if returncode != 0:
            logger.error(f"[{company}] bridge.mjs failed with code {returncode}")
            logs_list.append({"company": company, "status": "FAILED", "jobs_found": 0, "message": "Bridge execution failed"})
            return
            
        data = json.loads(stdout_data)
        if "error" in data:
            logger.error(f"[{company}] universal engine error: {data['error']}")
            logs_list.append({"company": company, "status": "FAILED", "jobs_found": 0, "message": data['error']})
            return
            
        jobs_found_count = 0
        provider = data.get("provider", "unknown")
        
        for job in data.get("jobs", []):
            title = job.get("title", "")
            location = job.get("location", "")
            job_url = job.get("url", "")
            
            if check_keywords_and_location(title, location, pos_kws, locs, negative_keywords=neg_kws):
                if not has_been_notified(db, job_url):
                    jobs_list.append({
                        # Aggregator boards (ITviec, RemoteOK, The Muse...) return the
                        # real employer per row; only single-company ATS entries rely on
                        # the entry's own name.
                        "company": job.get("company") or company,
                        "title": title,
                        "url": job_url,
                        "location": location,
                        "description": job.get("description", ""),
                        # lets the detail tier pick the platform fetcher (sources/detail/)
                        "ats_provider": provider if provider != "unknown" else None,
                    })
                    jobs_found_count += 1

        # Background push to Crowdsource API — all raw ATS jobs before keyword filtering
        raw_jobs = data.get("jobs", [])
        if raw_jobs:
            from backend.services.crowdsourcing import push_raw_jobs_async
            push_raw_jobs_async(company, raw_jobs)

        total_jobs_returned = len(data.get("jobs", []))
        # Use raw_network_count from bridge if available, otherwise fallback to jobs length
        raw_network_count = data.get("raw_network_count", total_jobs_returned)
        
        if total_jobs_returned > 0 and jobs_found_count == 0:
            logger.info(f"[{company}] Fetched {total_jobs_returned} jobs (from {raw_network_count} on network), but ALL were skipped (already in DB or filtered by location).")
        
        # Report the TOTAL raw jobs pulled from the portal network so the user knows the scraper actually worked!
        logs_list.append({"company": company, "status": f"SUCCESS ({provider})", "jobs_found": raw_network_count})
        
    except Exception as e:
        logger.error(f"[{company}] Error integrating universal engine: {e}")
        logs_list.append({"company": company, "status": "FAILED", "jobs_found": 0, "message": str(e)})
