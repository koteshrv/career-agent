"""Sync with career-agent-api, the crowdsourcing pool. Push-only:
  - push_jobs: upload all locally unpushed DB jobs in batches, earning credits.
  - push_raw_jobs: fire-and-forget called right after ATS scrape with the full
    raw (unfiltered) job list, so every job the portal returned gets contributed.
"""
import logging
import threading

import requests
from sqlalchemy.orm import Session

from backend.database import crud
from backend.database import models
from backend.core.config import config
from backend.services.tasks import task_manager

logger = logging.getLogger(__name__)

CROWDSOURCE_API_URL = config["crowdsource_api_url"] or "https://api.careeragent.fyi"

# career-agent-api caps a single push request at 1000 jobs.
PUSH_BATCH_LIMIT = 1000

REQUEST_TIMEOUT_SECONDS = 30


def sharing_enabled(settings) -> bool:
    """Crowdsourced sharing is opt-in: only an explicit True turns it on
    (NULL / missing / False all mean off)."""
    return getattr(settings, "crowdsourcing_enabled", None) is True


def _cloud_token(db: Session = None) -> str:
    """Settings.career_agent_cloud_token (decrypted), or None — also None while
    sharing is not opted into, so every push path is off by default. Opens its
    own session when called from a background thread without one."""
    try:
        if db is not None:
            s = crud.get_settings(db)
        else:
            from backend.database.database import SessionLocal
            with SessionLocal() as own_db:
                s = crud.get_settings(own_db)
        return (s.career_agent_cloud_token or None) if sharing_enabled(s) else None
    except Exception as e:
        logger.debug(f"[Crowdsource] Could not load cloud token: {e}")
        return None


def _headers(token: str) -> dict:
    """Auth headers for every hosted-API call."""
    return {"x-node-token": token, "Authorization": f"Bearer {token}"}


def _push_batch(jobs: list, label: str = "", token: str = None) -> dict:
    """Push a single batch (≤1000 jobs) to the API. Returns the response dict or error."""
    try:
        resp = requests.post(
            f"{CROWDSOURCE_API_URL}/v1/jobs",
            json={"jobs": jobs},
            headers=_headers(token),
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        if resp.status_code == 200:
            return resp.json()
        logger.warning(f"[Crowdsource]{label} Push rejected ({resp.status_code}): {resp.text[:200]}")
        return {"error": f"HTTP {resp.status_code}", "jobs_accepted": 0, "invalid_skipped": len(jobs)}
    except Exception as e:
        logger.warning(f"[Crowdsource]{label} Push failed: {e}")
        return {"error": str(e), "jobs_accepted": 0, "invalid_skipped": 0}


def push_jobs(db: Session, user_id: any = None) -> dict:
    """Push all locally unpushed DB jobs to the crowdsource pool (batches of 1000)."""
    token = _cloud_token(db)
    if not token:
        # Silent skip (no task, no warning): this runs every 10 minutes.
        logger.debug("[Crowdsource] No career_agent_cloud_token set; skipping push.")
        return {"success": False, "skipped": True, "reason": "No CareerAgent cloud token configured"}
    task_id = task_manager.start_task("Crowdsource Push", "Uploading local jobs...")

    settings = crud.get_settings(db)
    if not sharing_enabled(settings):
        task_manager.complete_task(task_id, success=False, error="Crowdsourcing disabled")
        return {"success": False, "skipped": True, "reason": "Crowdsourcing disabled in settings"}

    unpushed = crud.get_unpushed_jobs(db, limit=PUSH_BATCH_LIMIT)
    if not unpushed:
        task_manager.update_task(task_id, description="Nothing new to push.")
        task_manager.complete_task(task_id, success=True)
        return {"success": True, "skipped": False, "jobs_sent": 0, "message": "Nothing new to push."}

    jobs_payload = [
        {"company": j.company, "title": j.title, "location": j.location or "", "url": j.url}
        for j in unpushed
    ]

    result = _push_batch(jobs_payload, "", token)

    # Mark as pushed regardless of outcome — prevents infinite retry on unsupported domains
    crud.mark_jobs_crowdsource_pushed(db, [j.id for j in unpushed])

    accepted = result.get("jobs_accepted", 0)
    logger.info(f"[Crowdsource] Pushed {len(unpushed)} jobs — {accepted} accepted.")
    task_manager.update_task(task_id, description=f"Pushed {len(unpushed)} jobs, {accepted} accepted.")
    task_manager.complete_task(task_id, success=True)
    return {"success": True, "skipped": False, "jobs_sent": len(unpushed), **result}


def check_network_fingerprints(fingerprints: list, token: str = None) -> dict:
    """Bulk-check canonical job fingerprints against the central registry
    (POST /v1/jobs/check, batches of 1000). Returns {fingerprint: job_record}
    for already-indexed jobs, or {} on any failure — offline is never an error."""
    indexed = {}
    if not token:
        logger.debug("[Crowdsource] No career_agent_cloud_token set; skipping fingerprint check.")
        return indexed
    for i in range(0, len(fingerprints), PUSH_BATCH_LIMIT):
        chunk = fingerprints[i:i + PUSH_BATCH_LIMIT]
        try:
            resp = requests.post(
                f"{CROWDSOURCE_API_URL}/v1/jobs/check",
                json={"job_fingerprints": chunk},
                headers=_headers(token),
                timeout=REQUEST_TIMEOUT_SECONDS,
            )
            if resp.status_code == 200:
                indexed.update(resp.json().get("indexed", {}) or {})
            else:
                logger.warning(f"[Crowdsource] Fingerprint check rejected ({resp.status_code}): {resp.text[:200]}")
                break
        except Exception as e:
            logger.warning(f"[Crowdsource] Fingerprint check failed (offline?): {e}")
            break
    return indexed


def prefill_jobs_from_network(db: Session, db_jobs: list, settings=None) -> int:
    """Delta-sync pull (roadmap Phase 3): before full JDs are fetched, look up
    each job's canonical fingerprint in the shared registry and pre-fill
    structured_metadata (and the fingerprint itself) for already-indexed jobs.
    Honors both the community-participation toggle and the delta-sync flag.
    Returns the number of jobs pre-filled."""
    if settings is not None and (
        not sharing_enabled(settings)
        or getattr(settings, "crowdsource_delta_sync", True) is False
    ):
        return 0

    from backend.services.jd_fetcher import compute_job_fingerprint

    fp_map = {}
    for job in db_jobs:
        if job.structured_metadata or not job.url:
            continue
        fp = job.job_fingerprint or compute_job_fingerprint(job.url)
        fp_map.setdefault(fp, []).append(job)
    if not fp_map:
        return 0

    token = getattr(settings, "career_agent_cloud_token", None) if settings else None
    indexed = check_network_fingerprints(list(fp_map), token=token)
    if not indexed:
        return 0

    # jobs.job_fingerprint is UNIQUE — don't assign one that's already taken,
    # or shared by several rows in this batch (cross-listed URLs).
    taken = {
        row[0] for row in
        db.query(models.Job.job_fingerprint).filter(models.Job.job_fingerprint.in_(list(indexed))).all()
    }

    filled = 0
    for fp, record in indexed.items():
        meta = record.get("structured_metadata") if isinstance(record, dict) else None
        if not meta:
            continue
        if not isinstance(meta, str):
            import json as _json
            meta = _json.dumps(meta)
        jobs_for_fp = fp_map.get(fp, [])
        for job in jobs_for_fp:
            job.structured_metadata = meta
            filled += 1
        if fp not in taken and len(jobs_for_fp) == 1 and not jobs_for_fp[0].job_fingerprint:
            jobs_for_fp[0].job_fingerprint = fp
    if filled:
        db.commit()
        logger.info(f"[Crowdsource] Delta sync pre-filled {filled} job(s) from the network registry.")
    return filled


def push_raw_jobs(company: str, raw_jobs: list) -> None:
    """Fire-and-forget: push the full raw ATS job list (before keyword filtering)
    to the crowdsource pool in batches of 1000. Called in a background thread
    immediately after scraping so every portal job gets contributed."""
    if not raw_jobs:
        return

    jobs_payload = [
        {"company": company, "title": j.get("title", ""), "location": j.get("location", ""), "url": j.get("url", "")}
        for j in raw_jobs if j.get("title") and j.get("url")
    ]
    if not jobs_payload:
        return
    token = _cloud_token()
    if not token:
        logger.debug(f"[Crowdsource] No career_agent_cloud_token set; skipping raw push for {company}.")
        return

    total_accepted = 0
    total_skipped = 0
    for i in range(0, len(jobs_payload), PUSH_BATCH_LIMIT):
        chunk = jobs_payload[i:i + PUSH_BATCH_LIMIT]
        result = _push_batch(chunk, f" [{company} batch {i//PUSH_BATCH_LIMIT + 1}]", token)
        total_accepted += result.get("jobs_accepted", 0)
        total_skipped += result.get("invalid_skipped", 0)

    logger.info(f"[Crowdsource] {company}: pushed {len(jobs_payload)} raw jobs — {total_accepted} accepted, {total_skipped} skipped.")


def push_raw_jobs_async(company: str, raw_jobs: list) -> None:
    """Spawn a daemon thread to push raw jobs without blocking the scraper."""
    threading.Thread(target=push_raw_jobs, args=(company, raw_jobs), daemon=True).start()


def report_job(job_id: str, reason: str) -> dict:
    """Report a job to the crowdsource pool."""
    token = _cloud_token()
    if not token:
        return {"success": False, "reason": "No CareerAgent cloud token configured"}
    try:
        resp = requests.post(
            f"{CROWDSOURCE_API_URL}/v1/jobs/report",
            json={"job_id": job_id, "reason": reason},
            headers=_headers(token),
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        if resp.status_code == 200:
            return resp.json()
        logger.warning(f"[Crowdsource] Report rejected ({resp.status_code}): {resp.text[:200]}")
        return {"success": False, "reason": f"API returned {resp.status_code}"}
    except Exception as e:
        logger.warning(f"[Crowdsource] Report failed: {e}")
        return {"success": False, "reason": str(e)}
