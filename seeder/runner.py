#!/usr/bin/env python3
"""
runner.py — User 0 Genesis Seeder Engine for career-agent-seeder

Orchestrates full ATS discovery across companies in providers.json,
uses an asyncio worker queue with per-domain rate limiting, fetches missing JDs via the
Two-Tier Content Retriever (Fast HTTP -> Playwright fallback), extracts structured metadata via
local CLI, saves to local SQLite, and optionally pushes batches to api.careeragent.fyi.
"""

import argparse
import asyncio
import json
import logging
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
import random
from typing import Dict, List, Optional, Set
from urllib.parse import urlparse

import httpx

from database.db import init_db, get_existing_fingerprints, upsert_job
from fetcher.jd_fetcher import compute_job_fingerprint, fetch_jd_two_tier
from extractor.ai_extractor import extract_job_metadata

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | [%(name)s] %(message)s"
)
logger = logging.getLogger("seeder")

class DomainRateLimiter:
    """
    Ensures polite pacing across concurrent workers.
    Enforces a minimum cooldown interval between requests to the same domain.
    Uses schedule reservation inside the lock and sleeps outside the lock
    so that requests to different domains never block each other.
    Includes anti-fingerprinting randomized jitter.
    """
    def __init__(self, min_delay_seconds: float = 1.0, jitter_ratio: float = 0.25):
        self.min_delay = min_delay_seconds
        self.jitter_ratio = jitter_ratio
        self.scheduled_times: Dict[str, float] = {}
        self._lock = asyncio.Lock()

    async def wait(self, url: str):
        if not url:
            return
        try:
            domain = urlparse(url).netloc.lower()
        except Exception:
            return
        if not domain:
            return

        jitter = random.uniform(0.0, self.min_delay * self.jitter_ratio) if self.jitter_ratio > 0 else 0.0
        effective_delay = self.min_delay + jitter

        async with self._lock:
            now = time.monotonic()
            last_scheduled = self.scheduled_times.get(domain, 0.0)
            target_time = max(now, last_scheduled + effective_delay)
            self.scheduled_times[domain] = target_time
            wait_time = target_time - now

        if wait_time > 0:
            await asyncio.sleep(wait_time)


def load_all_providers(file_path: str = "providers.json") -> List[Dict]:
    if not os.path.exists(file_path):
        logger.error(f"Providers file not found: {file_path}")
        return []
    try:
        with open(file_path, "r") as f:
            return json.load(f)
    except Exception as e:
        logger.error(f"Failed to read {file_path}: {e}")
        return []

def scrape_provider_unfiltered(target: Dict) -> List[Dict]:
    company = target.get("company", "Unknown")
    url = target.get("url") or target.get("api")
    if not url and not target.get("provider"):
        return []

    entry = {
        **target,
        "name": company,
        "careers_url": url,
        "keywords": [],
        "title_filter": {"positive": [], "negative": []}
    }

    script_path = Path(__file__).parent / "sources" / "bridge.mjs"
    import subprocess
    try:
        proc = subprocess.run(
            ["node", str(script_path), json.dumps(entry)],
            capture_output=True,
            text=True,
            timeout=180,
            stdin=subprocess.DEVNULL
        )
        if proc.returncode != 0:
            logger.warning(f"[{company}] Bridge failed with code {proc.returncode}: {proc.stderr[:150]}")
            return []
        data = json.loads(proc.stdout)
        jobs = data.get("jobs", [])
        return jobs
    except Exception as e:
        logger.warning(f"[{company}] Scrape error: {e}")
        return []

def check_remote_fingerprints(fingerprints: List[str], api_url: str) -> Dict:
    if not fingerprints or not api_url:
        return {"indexed": {}, "missing_fingerprints": fingerprints}
    try:
        endpoint = f"{api_url.rstrip('/')}/v1/jobs/check"
        with httpx.Client(timeout=20.0) as client:
            resp = client.post(endpoint, json={"fingerprints": fingerprints[:1000]})
            if resp.status_code == 200:
                return resp.json()
            logger.warning(f"API /v1/jobs/check returned {resp.status_code}: {resp.text[:120]}")
    except Exception as e:
        logger.warning(f"Failed to query {api_url}/v1/jobs/check: {e}")
    return {"indexed": {}, "missing_fingerprints": fingerprints}

def push_jobs_to_central_api(jobs: List[Dict], api_url: str) -> bool:
    if not jobs or not api_url:
        return False
    endpoint = f"{api_url.rstrip('/')}/v1/jobs"
    try:
        payload = {"jobs": jobs}
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(endpoint, json=payload)
            if resp.status_code in (200, 201):
                logger.info(f"Successfully pushed batch of {len(jobs)} jobs to {api_url}")
                return True
            else:
                logger.error(f"Failed to push jobs: HTTP {resp.status_code} - {resp.text[:150]}")
    except Exception as e:
        logger.error(f"Error pushing batch to central API: {e}")
    return False

async def job_worker(
    worker_id: int,
    queue: asyncio.Queue,
    rate_limiter: DomainRateLimiter,
    session_factory,
    cli_preference: Optional[str],
    enriched_sink: List[Dict],
    total_count: int,
    progress_counter: Dict[str, int],
    counter_lock: asyncio.Lock
):
    """
    Concurrent worker processing jobs from the queue with rate-limited fetch.
    """
    while True:
        job = await queue.get()
        if job is None:
            queue.task_done()
            break

        async with counter_lock:
            progress_counter["done"] += 1
            current_num = progress_counter["done"]

        title = job.get("title", "Unknown")
        company = job.get("company", "Unknown")
        url = job.get("url", "")
        location = job.get("location", "Unknown")
        ats_provider = job.get("provider", "generic")

        logger.info(f"[W{worker_id}] [{current_num}/{total_count}] Processing: {company} - {title}")

        # 1. Fetch JD Text (Fast HTTP or Playwright) with polite rate limiting
        jd_text = job.get("description") or ""
        fetch_duration = 0.0
        if not jd_text or len(jd_text.strip()) < 100:
            await rate_limiter.wait(url)
            t_fetch_start = time.perf_counter()
            jd_text, liveness = await fetch_jd_two_tier(url, allow_playwright=True)
            fetch_duration = time.perf_counter() - t_fetch_start
            if not jd_text or liveness == "expired":
                logger.warning(f"[W{worker_id}] Skipped (no content or expired) in {fetch_duration:.2f}s: {title}")
                queue.task_done()
                continue
            logger.info(f"[W{worker_id}] [Fetch] Finished in {fetch_duration:.2f}s ({len(jd_text):,} chars) for: {title}")

        # 2. Extract structured metadata & clean markdown JD using Local CLI
        t_ai_start = time.perf_counter()
        extraction = extract_job_metadata(jd_text, title, company, preferred_cli=cli_preference)
        ai_duration = time.perf_counter() - t_ai_start
        metadata = extraction.get("structured_metadata") or {k: v for k, v in extraction.items() if k != "cleaned_description"}
        cleaned_jd = extraction.get("cleaned_description") or jd_text

        # 3. Print live console output
        preview = cleaned_jd[:280].replace("\n", " ").strip()
        print("\n" + "="*80)
        print(f"📌 [W{worker_id}] [{current_num}/{total_count}] {company} — {title}")
        print(f"🔗 URL: {url}")
        print(f"📍 Location: {location} | ATS: {ats_provider}")
        print(f"⏱️ Timings: Fetch: {fetch_duration:.2f}s | AI Extraction: {ai_duration:.2f}s")
        print(f"📄 Cleaned Description Length: {len(cleaned_jd)} characters (Raw Scraped: {len(jd_text)})")
        print(f"📝 Cleaned Markdown Preview:\n{preview}...")
        print(f"\n🤖 Extracted Structured Metadata:\n{json.dumps(metadata, indent=2)}")
        print("="*80 + "\n")

        # 4. Save locally in SQLite (storing clean Markdown JD)
        db_record = {
            "fingerprint": job["fingerprint"],
            "company": company,
            "title": title,
            "url": url,
            "location": location,
            "workplace": metadata.get("remote_policy", "onsite"),
            "raw_description": cleaned_jd,
            "structured_metadata": metadata,
            "status": "enriched"
        }
        upsert_job(session_factory, db_record)

        # 5. Add to payload sink for remote API push (stores clean Markdown JD and AI metadata)
        safe_jd = cleaned_jd.encode('utf-8')[:63000].decode('utf-8', errors='ignore') if cleaned_jd else ""
        api_record = {
            # Canonical OpenAPI schema fields (expected by POST /v1/jobs)
            "job_fingerprint": job["fingerprint"],
            "company": company,
            "title": title,
            "url": url,
            "location": location,
            "ats_provider": ats_provider,
            "workplace_type": metadata.get("remote_policy", "onsite"),
            "raw_description": safe_jd,
            "structured_metadata": metadata,
            "posted_at": datetime.now(timezone.utc).isoformat(),

            # Backward-compatibility aliases
            "canonical_url": url,
            "company_name": company,
            "job_title": title,
            "location_raw": location,
            "description_raw": safe_jd,
            "discovered_at": datetime.now(timezone.utc).isoformat()
        }
        enriched_sink.append(api_record)
        queue.task_done()

async def run_seeder_async(
    limit_companies: Optional[int],
    max_jobs_per_company: Optional[int],
    company_filter: Optional[str],
    concurrency: int,
    min_domain_delay: float,
    cli_preference: Optional[str],
    no_push: bool,
    api_url: str,
    db_path: str,
    target_url: Optional[str] = None,
    job_title: Optional[str] = None
):
    if target_url:
        logger.info(f"=== Direct URL Test Mode: {target_url} ===")
        t_fetch_start = time.perf_counter()
        text, liveness = await fetch_jd_two_tier(target_url)
        fetch_duration = time.perf_counter() - t_fetch_start
        logger.info(f"Fetch result: liveness='{liveness}', text_length={len(text) if text else 0} chars | Fetch Time: {fetch_duration:.2f}s")
        if text and liveness == "active":
            comp = company_filter or "TCS"
            title = job_title or "Test Role"
            logger.info(f"Extracting metadata using CLI '{cli_preference or 'default'}' for {comp} - {title}...")
            t_ai_start = time.perf_counter()
            meta = extract_job_metadata(text, title, comp, preferred_cli=cli_preference)
            ai_duration = time.perf_counter() - t_ai_start
            logger.info(f"AI Extraction completed in {ai_duration:.2f}s")
            logger.info(f"Successfully Extracted Metadata:\n{json.dumps(meta, indent=2)}")
        return

    session_factory = init_db(db_path)
    all_targets = load_all_providers("providers.json")
    if not all_targets:
        logger.error("No targets available. Exiting.")
        return

    if company_filter:
        targets = [t for t in all_targets if t.get("company", "").lower() == company_filter.lower()]
        if not targets:
            logger.error(f"Company '{company_filter}' not found in providers.json")
            return
    elif limit_companies:
        targets = all_targets[:limit_companies]
    else:
        targets = all_targets

    logger.info(f"=== Starting Genesis Seeder (Concurrency: {concurrency}, Domain Cooldown: {min_domain_delay}s) ===")
    logger.info(f"Loaded {len(targets)} target companies for discovery sweep.")

    # Phase 1: Unfiltered Discovery
    t_discovery_start = time.perf_counter()
    discovered_jobs: List[Dict] = []
    for idx, target in enumerate(targets, 1):
        company = target.get("company", "Unknown")
        t_co_start = time.perf_counter()
        logger.info(f"[{idx}/{len(targets)}] Scraping all listings for: {company}")
        try:
            raw_jobs = scrape_provider_unfiltered(target)
            co_duration = time.perf_counter() - t_co_start
            for j in raw_jobs:
                u = j.get("url")
                t = j.get("title")
                if u and t:
                    fp = compute_job_fingerprint(u, t)
                    j["fingerprint"] = fp
                    j["company"] = company
                    j["provider"] = target.get("provider", "generic")
                    discovered_jobs.append(j)
            logger.info(f" -> Found {len(raw_jobs)} jobs for {company} in {co_duration:.2f}s")
        except Exception as e:
            logger.warning(f"Error scraping {company}: {e}")

    total_disc_time = time.perf_counter() - t_discovery_start
    logger.info(f"\nDiscovery complete: {len(discovered_jobs)} total active jobs across {len(targets)} companies in {total_disc_time:.2f}s.")
    if not discovered_jobs:
        logger.info("No jobs discovered. Exiting.")
        return

    # Phase 2: Deduplication against Local SQLite
    all_fps = [j["fingerprint"] for j in discovered_jobs]
    existing_local_fps = get_existing_fingerprints(session_factory, all_fps)
    logger.info(f"Local SQLite cache contains {len(existing_local_fps)} of these jobs.")
    delta_jobs = [j for j in discovered_jobs if j["fingerprint"] not in existing_local_fps]

    # Phase 3: Deduplication against Central Registry (if not disabled)
    if not no_push and delta_jobs:
        logger.info(f"Checking {len(delta_jobs)} candidate jobs against central registry: {api_url}")
        delta_fps = [j["fingerprint"] for j in delta_jobs]
        remote_status = check_remote_fingerprints(delta_fps, api_url)
        indexed_remote_fps = set(remote_status.get("indexed", {}).keys())
        logger.info(f"Central registry returned {len(indexed_remote_fps)} pre-indexed jobs.")
        delta_jobs = [j for j in delta_jobs if j["fingerprint"] not in indexed_remote_fps]

    if max_jobs_per_company and delta_jobs:
        delta_jobs = delta_jobs[:max_jobs_per_company]

    logger.info(f"Jobs requiring processing/ingestion: {len(delta_jobs)}")
    if not delta_jobs:
        logger.info("All discovered jobs are already indexed! Done.")
        return

    # Phase 4: Concurrent Worker Ingestion
    queue: asyncio.Queue = asyncio.Queue()
    for j in delta_jobs:
        queue.put_nowait(j)

    rate_limiter = DomainRateLimiter(min_delay_seconds=min_domain_delay)
    enriched_sink: List[Dict] = []
    progress_counter = {"done": 0}
    counter_lock = asyncio.Lock()

    workers = []
    for w_id in range(1, concurrency + 1):
        w = asyncio.create_task(
            job_worker(
                worker_id=w_id,
                queue=queue,
                rate_limiter=rate_limiter,
                session_factory=session_factory,
                cli_preference=cli_preference,
                enriched_sink=enriched_sink,
                total_count=len(delta_jobs),
                progress_counter=progress_counter,
                counter_lock=counter_lock
            )
        )
        workers.append(w)

    await queue.join()

    # Stop workers
    for _ in workers:
        await queue.put(None)
    await asyncio.gather(*workers)

    # Phase 5: Push to Central API in batches
    if no_push:
        logger.info(f"Push disabled (--no-push): {len(enriched_sink)} jobs saved locally in SQLite.")
    else:
        logger.info(f"Pushing {len(enriched_sink)} newly enriched jobs to {api_url} in batches of 50...")
        batch_size = 50
        for i in range(0, len(enriched_sink), batch_size):
            batch = enriched_sink[i:i + batch_size]
            push_jobs_to_central_api(batch, api_url)

    logger.info("=== Genesis Seeder Sweep Completed Successfully ===")

def main():
    parser = argparse.ArgumentParser(description="User 0 Genesis Seeder Engine")
    parser.add_argument("--limit", type=int, default=None, help="Limit number of companies to scrape")
    parser.add_argument("--max-jobs", type=int, default=None, help="Limit total jobs to process")
    parser.add_argument("--company", type=str, default=None, help="Filter for single company name (e.g. 'Meesho', 'TCS')")
    parser.add_argument("--concurrency", type=int, default=int(os.environ.get("SEEDER_CONCURRENCY", "4")), help="Number of concurrent workers (default: 4)")
    parser.add_argument("--domain-delay", type=float, default=float(os.environ.get("SEEDER_DOMAIN_DELAY", "1.0")), help="Minimum delay between requests to same domain in seconds (default: 1.0)")
    parser.add_argument("--cli", type=str, default=os.environ.get("LOCAL_CLI", "agy"), help="Preferred local CLI ('agy' or 'claude')")
    parser.add_argument("--no-push", action="store_true", help="Save locally in SQLite only, skip pushing to api.careeragent.fyi")
    parser.add_argument("--api-url", type=str, default=os.environ.get("CENTRAL_API_URL", "https://api.careeragent.fyi"), help="Central API endpoint")
    parser.add_argument("--db-path", type=str, default=os.environ.get("DATABASE_PATH", ".data/seeder.db"), help="Path to local SQLite database")

    parser.add_argument("--url", type=str, default=None, help="Directly test a single job URL (skips discovery sweep)")
    parser.add_argument("--title", type=str, default="Job Role", help="Job title for --url testing")

    args = parser.parse_args()
    asyncio.run(run_seeder_async(
        limit_companies=args.limit,
        max_jobs_per_company=args.max_jobs,
        company_filter=args.company,
        concurrency=args.concurrency,
        min_domain_delay=args.domain_delay,
        cli_preference=args.cli,
        no_push=args.no_push,
        api_url=args.api_url,
        db_path=args.db_path,
        target_url=args.url,
        job_title=args.title
    ))

if __name__ == "__main__":
    main()

