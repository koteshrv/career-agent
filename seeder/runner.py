#!/usr/bin/env python3
"""
runner.py — User 0 Genesis Seeder Engine for career-agent-seeder

Supports a decoupled Two-Stage Pipeline:
  Stage 1 (--fetch-only): High-speed board discovery & JD fetching (Fast HTTP + Playwright)
                         persisting raw JDs into local SQLite cache (.data/seeder.db) with 0 AI calls.
  Stage 2 (--enrich-only): Parallel AI extraction across Google AI Studio Gemma models
                          (gemma-4-31b-it + gemma-4-26b-a4b-it) using multi-key SlotPool.
  Default: End-to-end execution of both stages.
"""

import argparse
import asyncio
import json
import logging
import os
import random
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Set
from urllib.parse import urlparse

import httpx

from database.db import (
    get_db_stats,
    get_existing_fingerprints,
    get_jobs_for_enrichment,
    init_db,
    upsert_job,
)
from extractor.ai_extractor import (
    PRIMARY_MODEL,
    SECONDARY_MODEL,
    SlotPool,
    extract_job_metadata_async,
)
from fetcher.jd_fetcher import compute_job_fingerprint, fetch_jd_two_tier

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | [%(name)s] %(message)s"
)
logger = logging.getLogger("seeder")


class DomainRateLimiter:
    """
    Ensures polite pacing across concurrent workers.
    Enforces a minimum cooldown interval between requests to the same domain.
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
        now = time.monotonic()

        async with self._lock:
            scheduled = self.scheduled_times.get(domain, 0.0)
            target_time = max(now, scheduled + self.min_delay) + jitter
            self.scheduled_times[domain] = target_time
            sleep_duration = max(0.0, target_time - now)

        if sleep_duration > 0:
            await asyncio.sleep(sleep_duration)


def load_all_providers(providers_path: str = "providers.json") -> List[Dict]:
    p = Path(providers_path)
    if not p.exists():
        logger.error(f"Providers file not found: {providers_path}")
        return []
    with open(p, "r", encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, list):
        return data
    elif isinstance(data, dict):
        return data.get("companies", [])
    return []


def scrape_provider_unfiltered(provider_target: Dict) -> List[Dict]:
    """Calls bridge.mjs to perform raw unfiltered job discovery for a provider."""
    import subprocess
    cmd = ["node", "sources/bridge.mjs", json.dumps(provider_target)]
    result = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=180
    )
    if result.returncode != 0:
        logger.warning(f"Discovery script error for {provider_target.get('company')}: {result.stderr.strip()}")
        return []
    
    stdout = result.stdout.strip()
    if not stdout:
        return []
    
    try:
        data = json.loads(stdout)
        if isinstance(data, list):
            return data
        elif isinstance(data, dict):
            return data.get("jobs", [])
    except Exception as e:
        logger.warning(f"Failed to parse bridge output for {provider_target.get('company')}: {e}")
    return []


def check_remote_fingerprints(fingerprints: List[str], api_url: str = "https://api.careeragent.fyi") -> Dict:
    """Checks central API /v1/jobs/check for already ingested fingerprints."""
    if not fingerprints:
        return {}
    url = f"{api_url.rstrip('/')}/v1/jobs/check"
    try:
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(url, json={"job_fingerprints": fingerprints})
            if resp.status_code == 200:
                return resp.json()
            else:
                logger.warning(f"Remote fingerprint check failed with code {resp.status_code}")
    except Exception as e:
        logger.warning(f"Remote fingerprint check connection error: {e}")
    return {}


def push_jobs_to_central_api(jobs: List[Dict], api_url: str = "https://api.careeragent.fyi") -> bool:
    """Pushes a batch of enriched jobs to POST /v1/jobs."""
    if not jobs:
        return True
    url = f"{api_url.rstrip('/')}/v1/jobs"
    try:
        with httpx.Client(timeout=45.0) as client:
            resp = client.post(url, json=jobs)
            if resp.status_code in (200, 201):
                logger.info(f"Successfully pushed batch of {len(jobs)} jobs to {url}")
                return True
            else:
                logger.error(f"Pushing jobs failed with code {resp.status_code}: {resp.text[:200]}")
    except Exception as e:
        logger.error(f"Pushing jobs connection error: {e}")
    return False


async def job_worker(
    worker_id: int,
    queue: asyncio.Queue,
    rate_limiter: DomainRateLimiter,
    session_factory,
    slot_pool: Optional[SlotPool],
    http_client: httpx.AsyncClient,
    enriched_sink: List[Dict],
    total_count: int,
    progress_counter: Dict[str, int],
    counter_lock: asyncio.Lock,
    mode: str = "all",  # "fetch_only", "enrich_only", "all"
):
    """
    Concurrent worker processing jobs from the queue with rate-limited fetch
    and parallel Gemma slot-pool AI extraction.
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
        t_job_start = time.perf_counter()
        start_clock = datetime.now().strftime("%H:%M:%S")
        pct = round((current_num / total_count) * 100, 1)

        logger.info(f"[W{worker_id}] [{current_num}/{total_count} ({pct}%)] ⏳ Started at {start_clock} | {company} - {title}")

        # -------------------------------------------------------------
        # STAGE 1: Fetch Full JD Text (Skipped in enrich_only mode)
        # -------------------------------------------------------------
        jd_text = job.get("raw_description") or job.get("description") or ""
        fetch_duration = 0.0

        if mode != "enrich_only" and (not jd_text or len(jd_text.strip()) < 100):
            await rate_limiter.wait(url)
            t_fetch_start = time.perf_counter()
            jd_text, liveness = await fetch_jd_two_tier(url, allow_playwright=True)
            fetch_duration = time.perf_counter() - t_fetch_start
            if not jd_text or liveness == "expired":
                logger.warning(f"[W{worker_id}] Skipped (no content or expired) in {fetch_duration:.2f}s: {title}")
                queue.task_done()
                continue
            logger.info(f"[W{worker_id}] [Fetch] Finished in {fetch_duration:.2f}s ({len(jd_text):,} chars) for: {title}")

        # If in fetch_only mode, save to SQLite with status='fetched' and stop
        if mode == "fetch_only":
            db_record = {
                "fingerprint": job["fingerprint"],
                "company": company,
                "title": title,
                "url": url,
                "location": location,
                "workplace": "onsite",
                "raw_description": jd_text,
                "status": "fetched",
            }
            upsert_job(session_factory, db_record)
            logger.info(f"[W{worker_id}] Saved raw JD ({len(jd_text):,} chars) to SQLite [status: fetched]")
            fetch_total_dur = time.perf_counter() - t_job_start
            end_clock = datetime.now().strftime("%H:%M:%S")
            logger.info(
                f"[W{worker_id}] [{current_num}/{total_count}] ✅ Saved raw JD ({len(jd_text):,} chars) "
                f"in {fetch_total_dur:.2f}s (Started: {start_clock} | Ended: {end_clock})"
            )
            queue.task_done()
            continue

        # -------------------------------------------------------------
        # STAGE 2: Parallel AI Extraction via Gemma SlotPool
        # -------------------------------------------------------------
        if not slot_pool:
            logger.error(f"[W{worker_id}] SlotPool is required for AI enrichment. Skipping.")
            queue.task_done()
            continue

        t_ai_start = time.perf_counter()
        extraction = await extract_job_metadata_async(
            raw_description=jd_text,
            title=title,
            company=company,
            slot_pool=slot_pool,
            http_client=http_client,
        )
        ai_duration = time.perf_counter() - t_ai_start
        total_job_duration = time.perf_counter() - t_job_start
        end_clock = datetime.now().strftime("%H:%M:%S")

        slot_used = extraction.pop("_slot_used", "N/A")
        token_usage = extraction.pop("_tokens", {})
        ai_elapsed = extraction.pop("_elapsed_sec", ai_duration)

        metadata = extraction.get("structured_metadata") or {
            k: v for k, v in extraction.items() if k != "cleaned_description"
        }
        cleaned_jd = extraction.get("cleaned_description") or jd_text

        # Live console output preview
        preview = cleaned_jd[:280].replace("\n", " ").strip()
        print("\n" + "=" * 80)
        print(f"📌 [W{worker_id}] [{current_num}/{total_count}] {company} — {title}")
        print(f"📌 [W{worker_id}] [{current_num}/{total_count} ({pct}%)] {company} — {title}")
        print(f"🔗 URL: {url}")
        print(f"📍 Location: {location} | ATS: {ats_provider}")
        print(f"⏱️  Timings: Fetch: {fetch_duration:.2f}s | Gemma Extraction: {ai_duration:.2f}s")
        print(f"📄 Cleaned Description: {len(cleaned_jd)} chars (Raw Scraped: {len(jd_text)})")
        print(f"⏱️  Timeline:")
        print(f"   • Started at       : {start_clock}")
        print(f"   • Finished at      : {end_clock}")
        print(f"   • Fetch Duration   : {fetch_duration:.2f}s")
        print(f"   • AI Slot Duration : {ai_elapsed:.2f}s")
        print(f"   • Total Turnaround : {total_job_duration:.2f}s")
        print(f"📊 Metrics & Resources:")
        print(f"   • AI Slot Channel  : {slot_used}")
        print(f"   • Tokens (in/out)  : in={token_usage.get('in', 0):,} | out={token_usage.get('out', 0):,} | total={token_usage.get('total', 0):,}")
        print(f"   • Content Length   : Scraped: {len(jd_text):,} chars ➔ Clean Markdown: {len(cleaned_jd):,} chars")
        print(f"📝 Cleaned Markdown Preview:\n{preview}...")
        print(f"\n🤖 Extracted Structured Metadata:\n{json.dumps(metadata, indent=2)}")
        print("=" * 80 + "\n")

        # Save locally in SQLite as 'enriched'
        db_record = {
            "fingerprint": job["fingerprint"],
            "company": company,
            "title": title,
            "url": url,
            "location": location,
            "workplace": metadata.get("remote_policy", "onsite"),
            "raw_description": cleaned_jd,
            "structured_metadata": metadata,
            "status": "enriched",
        }
        upsert_job(session_factory, db_record)

        # Add to remote push sink
        safe_jd = cleaned_jd.encode("utf-8")[:63000].decode("utf-8", errors="ignore") if cleaned_jd else ""
        api_record = {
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
            "canonical_url": url,
            "company_name": company,
            "job_title": title,
            "location_raw": location,
            "description_raw": safe_jd,
            "discovered_at": datetime.now(timezone.utc).isoformat(),
        }
        enriched_sink.append(api_record)
        queue.task_done()


async def run_seeder_async(
    limit_companies: Optional[int],
    max_jobs: Optional[int],
    company_filter: Optional[str],
    concurrency: Optional[int],
    min_domain_delay: float,
    no_push: bool,
    api_url: str,
    db_path: str,
    target_url: Optional[str] = None,
    job_title: Optional[str] = None,
    fetch_only: bool = False,
    enrich_only: bool = False,
    api_keys: Optional[List[str]] = None,
    primary_model: str = PRIMARY_MODEL,
    secondary_model: str = SECONDARY_MODEL,
):
    session_factory = init_db(db_path)

    # -------------------------------------------------------------
    # DIRECT URL TEST MODE
    # -------------------------------------------------------------
    if target_url:
        logger.info(f"=== Direct URL Mode: {target_url} ===")
        t_fetch_start = time.perf_counter()
        text, liveness = await fetch_jd_two_tier(target_url)
        fetch_duration = time.perf_counter() - t_fetch_start
        logger.info(f"Fetch result: liveness='{liveness}', length={len(text) if text else 0} chars ({fetch_duration:.2f}s)")
        
        if text and liveness == "active":
            comp = company_filter or "Target Company"
            title = job_title or "Target Role"
            fp = compute_job_fingerprint(target_url, title)

            if fetch_only:
                db_record = {
                    "fingerprint": fp,
                    "company": comp,
                    "title": title,
                    "url": target_url,
                    "location": "Unknown",
                    "workplace": "onsite",
                    "raw_description": text,
                    "status": "fetched",
                }
                upsert_job(session_factory, db_record)
                logger.info(f"Saved raw JD to SQLite ({db_path}) with status='fetched'.")
                return

            slot_pool = SlotPool(api_keys=api_keys, primary_model=primary_model, secondary_model=secondary_model)
            logger.info("Extracting structured metadata using Gemma SlotPool...")
            t_ai_start = time.perf_counter()
            meta = await extract_job_metadata_async(text, title, comp, slot_pool=slot_pool)
            ai_duration = time.perf_counter() - t_ai_start
            logger.info(f"Gemma Extraction completed in {ai_duration:.2f}s")
            logger.info(f"Extracted Metadata:\n{json.dumps(meta, indent=2)}")
        return

    # -------------------------------------------------------------
    # STAGE 2 ONLY: ENRICH-ONLY MODE
    # -------------------------------------------------------------
    if enrich_only:
        logger.info(f"=== Stage 2: Parallel Gemma AI Enrichment Mode ===")
        pending_jobs = get_jobs_for_enrichment(session_factory, limit=max_jobs)
        if not pending_jobs:
            logger.info("No pending 'fetched' jobs found in SQLite database. All jobs are enriched!")
            stats = get_db_stats(session_factory)
            logger.info(f"Current DB Stats: {stats}")
            return

        slot_pool = SlotPool(api_keys=api_keys, primary_model=primary_model, secondary_model=secondary_model)
        if slot_pool.total_slots == 0:
            logger.error("No valid Gemma API keys configured! Cannot proceed with enrichment.")
            return

        effective_concurrency = concurrency or max(2, slot_pool.total_slots)
        logger.info(
            f"Enriching {len(pending_jobs)} jobs from SQLite with {effective_concurrency} "
            f"parallel workers across {slot_pool.total_slots} Gemma slots."
        )

        queue: asyncio.Queue = asyncio.Queue()
        for j in pending_jobs:
            queue.put_nowait(j)

        rate_limiter = DomainRateLimiter(min_delay_seconds=min_domain_delay)
        enriched_sink: List[Dict] = []
        progress_counter = {"done": 0}
        counter_lock = asyncio.Lock()

        async with httpx.AsyncClient(timeout=95.0) as http_client:
            workers = []
            for w_id in range(1, effective_concurrency + 1):
                w = asyncio.create_task(
                    job_worker(
                        worker_id=w_id,
                        queue=queue,
                        rate_limiter=rate_limiter,
                        session_factory=session_factory,
                        slot_pool=slot_pool,
                        http_client=http_client,
                        enriched_sink=enriched_sink,
                        total_count=len(pending_jobs),
                        progress_counter=progress_counter,
                        counter_lock=counter_lock,
                        mode="enrich_only",
                    )
                )
                workers.append(w)

            await queue.join()
            for _ in workers:
                await queue.put(None)
            await asyncio.gather(*workers)

        if not no_push and enriched_sink:
            logger.info(f"Pushing {len(enriched_sink)} enriched jobs to {api_url} in batches of 50...")
            for i in range(0, len(enriched_sink), 50):
                push_jobs_to_central_api(enriched_sink[i:i + 50], api_url)
        else:
            logger.info(f"Enrichment completed: {len(enriched_sink)} jobs saved locally in SQLite.")

        stats = get_db_stats(session_factory)
        logger.info(f"=== Enrichment Completed. DB Stats: {stats} ===")
        return

    # -------------------------------------------------------------
    # STAGE 1 / FULL PIPELINE: DISCOVERY & FETCHING
    # -------------------------------------------------------------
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

    effective_concurrency = concurrency or (4 if fetch_only else 2)
    logger.info(
        f"=== Starting Seeder (Mode: {'Fetch-Only' if fetch_only else 'Full Pipeline'}, "
        f"Concurrency: {effective_concurrency}) ==="
    )
    logger.info(f"Loaded {len(targets)} target companies for discovery sweep.")

    # Phase 1: Unfiltered Board Discovery
    # Phase 1: Parallel Unfiltered Board Discovery
    t_discovery_start = time.perf_counter()
    discovered_jobs: List[Dict] = []
    for idx, target in enumerate(targets, 1):
    logger.info(f"Initiating parallel discovery across {len(targets)} companies with concurrency {effective_concurrency}...")

    discovery_semaphore = asyncio.Semaphore(effective_concurrency)

    async def scrape_target(idx: int, target: Dict) -> List[Dict]:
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
        async with discovery_semaphore:
            t_co_start = time.perf_counter()
            logger.info(f"[{idx}/{len(targets)}] Scraping all listings for: {company}")
            try:
                raw_jobs = await asyncio.to_thread(scrape_provider_unfiltered, target)
                co_duration = time.perf_counter() - t_co_start
                out_jobs = []
                for j in raw_jobs:
                    u = j.get("url")
                    t = j.get("title")
                    if u and t:
                        fp = compute_job_fingerprint(u, t)
                        j["fingerprint"] = fp
                        j["company"] = company
                        j["provider"] = target.get("provider", "generic")
                        out_jobs.append(j)
                logger.info(f"[{company}] -> Found {len(out_jobs)} jobs in {co_duration:.2f}s")
                return out_jobs
            except Exception as e:
                logger.warning(f"Error scraping {company}: {e}")
                return []

    discovery_tasks = [scrape_target(idx, target) for idx, target in enumerate(targets, 1)]
    company_results = await asyncio.gather(*discovery_tasks)

    discovered_jobs: List[Dict] = []
    for jobs in company_results:
        discovered_jobs.extend(jobs)

    total_disc_time = time.perf_counter() - t_discovery_start
    logger.info(
        f"\nDiscovery complete: {len(discovered_jobs)} total active jobs across "
        f"{len(targets)} companies in {total_disc_time:.2f}s."
    )
    if not discovered_jobs:
        logger.info("No jobs discovered. Exiting.")
        return

    # Phase 2: Deduplication against Local SQLite
    all_fps = [j["fingerprint"] for j in discovered_jobs]
    existing_local_fps = get_existing_fingerprints(session_factory, all_fps)
    logger.info(f"Local SQLite cache contains {len(existing_local_fps)} of these jobs.")
    delta_jobs = [j for j in discovered_jobs if j["fingerprint"] not in existing_local_fps]

    # Phase 3: Deduplication against Central Registry (if pushing and not fetch-only)
    if not no_push and not fetch_only and delta_jobs:
        logger.info(f"Checking {len(delta_jobs)} candidate jobs against central registry: {api_url}")
        delta_fps = [j["fingerprint"] for j in delta_jobs]
        remote_status = check_remote_fingerprints(delta_fps, api_url)
        indexed_remote_fps = set(remote_status.get("indexed", {}).keys())
        logger.info(f"Central registry returned {len(indexed_remote_fps)} pre-indexed jobs.")
        delta_jobs = [j for j in delta_jobs if j["fingerprint"] not in indexed_remote_fps]

    if max_jobs and delta_jobs:
        delta_jobs = delta_jobs[:max_jobs]

    logger.info(f"Jobs requiring processing/ingestion: {len(delta_jobs)}")
    if not delta_jobs:
        logger.info("All discovered jobs are already in database! Done.")
        return

    # Phase 4: Concurrent Worker Ingestion
    slot_pool = None
    if not fetch_only:
        slot_pool = SlotPool(api_keys=api_keys, primary_model=primary_model, secondary_model=secondary_model)

    queue = asyncio.Queue()
    for j in delta_jobs:
        queue.put_nowait(j)

    rate_limiter = DomainRateLimiter(min_delay_seconds=min_domain_delay)
    enriched_sink: List[Dict] = []
    progress_counter = {"done": 0}
    counter_lock = asyncio.Lock()

    worker_mode = "fetch_only" if fetch_only else "all"

    async with httpx.AsyncClient(timeout=95.0) as http_client:
        workers = []
        for w_id in range(1, effective_concurrency + 1):
            w = asyncio.create_task(
                job_worker(
                    worker_id=w_id,
                    queue=queue,
                    rate_limiter=rate_limiter,
                    session_factory=session_factory,
                    slot_pool=slot_pool,
                    http_client=http_client,
                    enriched_sink=enriched_sink,
                    total_count=len(delta_jobs),
                    progress_counter=progress_counter,
                    counter_lock=counter_lock,
                    mode=worker_mode,
                )
            )
            workers.append(w)

        await queue.join()
        for _ in workers:
            await queue.put(None)
        await asyncio.gather(*workers)

    # Phase 5: Push to Central API
    if not fetch_only:
        if no_push:
            logger.info(f"Push disabled (--no-push): {len(enriched_sink)} jobs saved locally in SQLite.")
        else:
            logger.info(f"Pushing {len(enriched_sink)} newly enriched jobs to {api_url} in batches of 50...")
            for i in range(0, len(enriched_sink), 50):
                push_jobs_to_central_api(enriched_sink[i:i + 50], api_url)

    stats = get_db_stats(session_factory)
    logger.info(f"=== Sweep Completed Successfully. DB Stats: {stats} ===")


def main():
    parser = argparse.ArgumentParser(description="User 0 Genesis Seeder Engine")
    parser.add_argument("--limit", type=int, default=None, help="Limit number of companies to scrape")
    parser.add_argument("--max-jobs", type=int, default=None, help="Limit total jobs to process")
    parser.add_argument("--company", type=str, default=None, help="Filter for single company name (e.g. 'Meesho', 'TCS')")
    parser.add_argument("--concurrency", type=int, default=None, help="Number of concurrent workers (default: auto-scaled)")
    parser.add_argument("--domain-delay", type=float, default=float(os.environ.get("SEEDER_DOMAIN_DELAY", "1.0")), help="Minimum delay between requests to same domain in seconds")
    
    # Pipeline stages
    parser.add_argument("--fetch-only", action="store_true", help="Stage 1: Crawl boards, fetch full JDs, save to SQLite with status='fetched' (0 AI calls)")
    parser.add_argument("--enrich-only", action="store_true", help="Stage 2: Read 'fetched' jobs from SQLite and enrich in parallel across Gemma SlotPool")

    # API Keys & Models
    parser.add_argument("--api-keys", type=str, default=None, help="Comma-separated Gemma API keys (overrides GEMMA_API_KEYS env)")
    parser.add_argument("--primary-model", type=str, default=PRIMARY_MODEL, help=f"Primary Gemma model (default: {PRIMARY_MODEL})")
    parser.add_argument("--secondary-model", type=str, default=SECONDARY_MODEL, help=f"Secondary Gemma model (default: {SECONDARY_MODEL})")

    # Central API & Database
    parser.add_argument("--no-push", action="store_true", help="Save locally in SQLite only, skip pushing to central API")
    parser.add_argument("--api-url", type=str, default=os.environ.get("CENTRAL_API_URL", "https://api.careeragent.fyi"), help="Central API endpoint")
    parser.add_argument("--db-path", type=str, default=os.environ.get("DATABASE_PATH", ".data/seeder.db"), help="Path to local SQLite database")

    # Direct URL testing
    parser.add_argument("--url", type=str, default=None, help="Directly test a single job URL")
    parser.add_argument("--title", type=str, default="Job Role", help="Job title for --url testing")

    args = parser.parse_args()

    parsed_keys = None
    if args.api_keys:
        parsed_keys = [k.strip() for k in args.api_keys.split(",") if k.strip()]

    asyncio.run(run_seeder_async(
        limit_companies=args.limit,
        max_jobs=args.max_jobs,
        company_filter=args.company,
        concurrency=args.concurrency,
        min_domain_delay=args.domain_delay,
        no_push=args.no_push,
        api_url=args.api_url,
        db_path=args.db_path,
        target_url=args.url,
        job_title=args.title,
        fetch_only=args.fetch_only,
        enrich_only=args.enrich_only,
        api_keys=parsed_keys,
        primary_model=args.primary_model,
        secondary_model=args.secondary_model,
    ))


if __name__ == "__main__":
    main()
