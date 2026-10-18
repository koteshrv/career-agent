"""Scraper orchestration: dispatches each target to its source-specific scraper
(backend/sources/), then runs bulk AI evaluation on everything collected.

Every name imported below is re-exported from this module for backward
compatibility — main.py, scheduler.py, and tests/check_targets.py all import
scraper functions directly from `backend.api_engine`.
"""
import asyncio
import json
import logging
from concurrent.futures import ThreadPoolExecutor
from backend.services.tasks import task_manager
from typing import List
from sqlalchemy.orm import Session

from backend.database import crud, models
from backend.services import ai_agent as agent
from backend.services import notifications
from backend.services.common import (
    load_locations, DEFAULT_KEYWORDS, default_sync_companies,
    check_keywords_and_location,
    load_keywords, load_targets, has_been_notified, record_job,
    get_active_companies, commit_jobs, process_jobs,
    load_filter_rules, check_jd_content, node_excludes,
)
from backend.services.universal_api import process_universal_api

logger = logging.getLogger(__name__)


def hamming_distance(hex1: str, hex2: str) -> int:
    """Compares two already-computed SimHash fingerprints (see
    backend/universal/process-content.mjs, which computes each one at fetch
    time) — pure integer arithmetic on two hex strings, not itself ATS/network
    processing, so it stays here rather than round-tripping through Node."""
    if not hex1 or not hex2:
        return 64
    return bin(int(hex1, 16) ^ int(hex2, 16)).count('1')


def bulk_evaluate_jobs(db: Session, user_id_or_jobs: any = None, jobs: list = None):
    """Takes a list of job dicts, chunks them into batches of 10, fetches HTML, strips it,
    and sends to Gemini for match evaluation. Then saves the match back to the DB quietly."""
    job_list = user_id_or_jobs if isinstance(user_id_or_jobs, list) else (jobs or [])
    if not job_list:
        return
    task_id = task_manager.start_task("AI Evaluation", f"Evaluating {len(job_list)} jobs...")

    # Decrypted copy: the raw row holds Fernet ciphertext for the API keys.
    settings = crud.get_settings(db)
    problem = agent.ai_config_problem(settings)
    if problem:
        logger.warning(f"Skipping AI evaluation: {problem}.")
        task_manager.complete_task(task_id, success=False, error=problem)
        return

    resume_text = agent.extract_resume_text()
    if not resume_text:
        logger.info("No resume found. Skipping AI evaluation.")
        task_manager.complete_task(task_id, success=False, error="No resume found. Please upload a resume in Settings.")
        return

    logger.info(f"Bulk evaluating {len(job_list)} jobs in batches of 10...")

    batch_size = 30
    sub_batch_size = 10

    # Load Level 2 content filter dealbreakers (from Settings excludes)
    content_negatives = []
    if settings and settings.excludes:
        try:
            ex = json.loads(settings.excludes)
            if isinstance(ex, list):
                content_negatives = [e.strip() for e in ex if isinstance(e, str) and e.strip()]
        except Exception:
            pass
    content_filter = {"negative": node_excludes(content_negatives)} if content_negatives else None

    # Track seen SimHash fingerprints across batches for Level 3 intra-batch deduplication
    seen_fingerprints = {}
    # Fingerprints already in the DB, loaded once (not re-queried per job). Jobs
    # fingerprinted during this run are covered by seen_fingerprints instead.
    db_fingerprints = db.query(
        models.Job.id, models.Job.fingerprint, models.Job.url, models.Job.company, models.Job.title
    ).filter(models.Job.fingerprint != None).all()
    evaluated_ids = []

    for i in range(0, len(job_list), batch_size):
        if task_manager.is_cancelled(task_id):
            logger.info(f"AI evaluation {task_id} was cancelled by user. Halting.")
            break

        batch = job_list[i:i+batch_size]
        batch_end = min(i + batch_size, len(job_list))
        task_manager.update_task(task_id, progress=int((i/len(job_list))*100), description=f"Evaluating jobs {i+1}–{batch_end} of {len(job_list)}...")

        # We need the real DB job IDs
        batch_urls = [j['url'] for j in batch]
        db_jobs = db.query(models.Job).filter(
            models.Job.url.in_(batch_urls)
        ).all()

        if not db_jobs:
            continue

        # Delta-sync pull (CROWDSOURCE_NETWORK_ROADMAP Phase 3): before fetching
        # any full JD, pre-fill structured_metadata for jobs the shared network
        # registry has already indexed. No-op offline or when disabled in Settings.
        try:
            from backend.services import crowdsourcing
            crowdsourcing.prefill_jobs_from_network(db, db_jobs, settings)
        except Exception as e:
            logger.warning(f"Network delta-sync prefill skipped: {e}")

        ai_payload = []

        # A job whose description is already populated (Chrome extension, or a
        # provider that returned it inline) keeps it. Everything else goes through
        # the same detail -> HTTP -> browser tiers as fetch-description, and only
        # text that passes clean_jd_text + jd_quality.assess is kept: plain HTTP
        # used to store SuccessFactors cookie banners and nav as the JD.
        # Always invoked from a synchronous context (scheduler job or background
        # task thread), so a fresh event loop via asyncio.run is safe and correct.
        to_fetch = [j for j in db_jobs if not (j.description and len(j.description) > 200)]
        fetched = asyncio.run(_fetch_jds_two_tier(to_fetch)) if to_fetch else {}
        items = {j.url: j.description for j in db_jobs if j not in to_fetch}
        items.update({u: text for u, (text, _) in fetched.items() if text})

        # process-jobs.mjs only fingerprints / classifies / content-filters known
        # text here; it never fetches (no None values are passed).
        processed = asyncio.run(process_jobs(items, content_filter=content_filter)) if items else {}
        for u, (text, status) in fetched.items():
            if not text:
                processed[u] = {"text": "", "fingerprint": "", "content_passed": True,
                                "liveness": "expired" if status == "expired" else "uncertain"}
            elif processed.get(u, {}).get("liveness") == "expired":
                # jd_quality already judged this text a live JD; a short JD without
                # an "apply now" line is not a dead posting.
                processed[u]["liveness"] = "active"

        for db_job in db_jobs:
            result = processed.get(db_job.url, {"text": "", "fingerprint": "", "liveness": "uncertain", "content_passed": True})
            raw_text = result.get("text", "")
            if raw_text and not db_job.description:
                db_job.description = raw_text

            # Level 4: Liveness Gate (skip expired / closed / 404 postings)
            if result.get("liveness") == "expired":
                logger.info(f"Skipping LLM eval for {db_job.url} - posting is DEAD.")
                db_job.status = "IGNORED"
                db_job.match_reason = "System detected the job posting is no longer available or closed."
                continue

            # Level 2: Content Filter Gate (skip postings with dealbreaker keywords in description)
            jd_text = raw_text or db_job.description or ""
            c_passed, c_term = check_jd_content(jd_text, content_negatives)
            if not c_passed or result.get("liveness") == "content_rejected" or not result.get("content_passed", True):
                term = c_term or result.get("dealbreaker", "")
                reason_msg = f"Excluded: {term}" if term else "Excluded by content filter (dealbreaker or non-target keyword in job description)."
                logger.info(f"Skipping LLM eval for {db_job.url} - {reason_msg}")
                db_job.status = "IGNORED"
                db_job.match_reason = reason_msg
                continue

            # Level 3: SimHash Cross-Listing & Repost Dedup (Hamming distance <= 5)
            fp = result.get("fingerprint")
            if fp:
                db_job.fingerprint = fp

                # 1. Intra-batch duplicate check
                is_dupe = False
                for s_fp, (s_co, s_title) in seen_fingerprints.items():
                    if hamming_distance(fp, s_fp) <= 5:
                        logger.info(f"Intra-batch duplicate detected! {db_job.url} matches {s_co} - {s_title}")
                        db_job.status = "IGNORED"
                        db_job.match_reason = f"Cross-listing duplicate of {s_co} - {s_title}"
                        is_dupe = True
                        break

                if not is_dupe:
                    # 2. Database duplicate check
                    for ej in db_fingerprints:
                        if ej.id != db_job.id and hamming_distance(fp, ej.fingerprint) <= 5:
                            logger.info(f"Cross-listing detected! {db_job.url} is a duplicate of {ej.url}")
                            db_job.status = "IGNORED"
                            db_job.match_reason = f"Cross-listing duplicate of {ej.company} - {ej.title}"
                            is_dupe = True
                            break

                if is_dupe:
                    continue
                seen_fingerprints[fp] = (db_job.company, db_job.title)

            # Level 5: AI Gating (only surviving clean jobs reach ai_payload)
            desc = raw_text or db_job.description or f"Role: {db_job.title} at {db_job.company}. Location: {db_job.location or 'Not specified'}."
            ai_payload.append({
                "id": db_job.id,
                "company": db_job.company,
                "title": db_job.title,
                "description": desc
            })

        logger.info(f"Sending {len(ai_payload)} jobs to AI concurrently (in sub-batches of {sub_batch_size})...")
        eval_results = []

        def eval_chunk(chunk):
            return agent.batch_evaluate_jobs(chunk, resume_text, settings)

        chunks = [ai_payload[k:k + sub_batch_size] for k in range(0, len(ai_payload), sub_batch_size)]

        with ThreadPoolExecutor(max_workers=3) as executor:
            for res in executor.map(eval_chunk, chunks):
                eval_results.extend(res)

        settings_row = db.query(models.Settings).first()  # re-read: user may change it mid-run
        min_match_score = getattr(settings_row, "min_match_score", 50) if settings_row else 50

        # Process results
        for res in eval_results:
            job_id = res.get("id")
            score = res.get("match_score")
            reason = res.get("match_reason")

            db_job = next((j for j in db_jobs if j.id == job_id), None)
            if db_job:
                evaluated_ids.append(job_id)
                db_job.match_score = score
                db_job.match_reason = reason
                db_job.score_match = str(res.get("score_match")) if res.get("score_match") else None
                db_job.score_north_star = str(res.get("score_north_star")) if res.get("score_north_star") else None
                db_job.score_comp = str(res.get("score_comp")) if res.get("score_comp") else None
                db_job.score_culture = str(res.get("score_culture")) if res.get("score_culture") else None
                db_job.score_red_flags = str(res.get("score_red_flags")) if res.get("score_red_flags") else None
                db_job.legitimacy_tier = str(res.get("legitimacy_tier")) if res.get("legitimacy_tier") else None

                # Only untriaged jobs get demoted: a low score must not pull a job
                # the user staged (SAVED/APPLIED/…) out of their pipeline.
                if db_job.status in ("NEW", "IGNORED"):
                    db_job.status = "IGNORED" if (score is not None and score < min_match_score) else "NEW"

                ext_id = res.get("external_id")
                if ext_id:
                    db_job.external_id = ext_id

                yoe = res.get("yoe")
                if yoe:
                    db_job.yoe = yoe

                # Save the cleaned JD, but never the "Role: X at Y" placeholder
                # sent for a job whose page gave no usable JD.
                if db_job.description:
                    cleaned_jd = res.get("cleaned_job_description")
                    if cleaned_jd:
                        db_job.description = cleaned_jd
        db.commit()

    if task_manager.is_cancelled(task_id):
        logger.info(f"AI evaluation {task_id} stopped.")
    else:
        task_manager.update_task(task_id, description=f"Evaluated {len(job_list)} jobs.", progress=100)
        task_manager.complete_task(task_id, success=True)

    notifications.notify_matches(db, evaluated_ids)


async def _fetch_jds_two_tier(jobs: list, concurrency: int = 8) -> dict:
    """{url: (text | None, status)} via jd_fetcher.fetch_jd_two_tier, `concurrency` at a time."""
    from backend.services import jd_fetcher
    sem = asyncio.Semaphore(concurrency)

    async def one(job):
        async with sem:
            try:
                return job.url, await jd_fetcher.fetch_jd_two_tier(
                    job.url, company=job.company, title=job.title or "", ats_provider=job.ats_provider)
            except Exception as e:
                logger.warning(f"JD fetch failed for {job.url}: {e}")
                return job.url, (None, "uncertain")

    return dict(await asyncio.gather(*(one(j) for j in jobs)))


def evaluate_new_jobs(db: Session, new_jobs: list) -> None:
    """Auto-evaluate a sync's new jobs: newest first, capped at Settings.max_eval_per_run.
    Skips (with a log line) when there's no resume or the current ai_mode isn't usable.
    Never raises: the sync itself already succeeded."""
    if not new_jobs:
        return
    try:
        settings = crud.get_settings(db)
        problem = agent.ai_config_problem(settings)
        if problem:
            logger.info(f"Skipping auto-evaluation of {len(new_jobs)} new jobs: {problem}.")
            return
        if not agent.list_resumes():
            logger.info(f"Skipping auto-evaluation of {len(new_jobs)} new jobs: no resume uploaded.")
            return
        cap = settings.max_eval_per_run if settings.max_eval_per_run is not None else 200
        # new_jobs is in insertion order, so reversed = newest first; dict dedupes URLs.
        urls = list(dict.fromkeys(j["url"] for j in reversed(new_jobs)))[:max(cap, 0)]
        if len(urls) < len(new_jobs):
            logger.info(f"Auto-evaluating the newest {len(urls)} of {len(new_jobs)} new jobs (max_eval_per_run={cap}).")
        bulk_evaluate_jobs(db, [{"url": u} for u in urls])
    except Exception as e:
        db.rollback()
        logger.error(f"Auto-evaluation failed: {e}")


def run_api_sync(db: Session, user_id: any = None, target_name: str = None, ignore_active_filter: bool = False):
    task_id = task_manager.start_task("API Sync Run", f"Syncing targets...")
    logger.info("=" * 60)
    logger.info("Starting Backend API Sync Engine...")
    targets = load_targets()
    filter_rules = load_filter_rules(db)
    keywords = filter_rules.get("positive", [])
    locations = load_locations(db)
    logger.info(f"Keywords (Level 1 Positive): {keywords}")
    logger.info(f"Excludes (Level 1 Negative): {filter_rules.get('negative', [])}")
    logger.debug(f"Loaded {len(targets)} total targets from providers.json")
    all_new_jobs = []
    new_jobs = []
    company_logs = []

    if target_name:
        targets = [t for t in targets if t.get("company") == target_name]
        logger.info(f"Syncing SINGLE requested company: {target_name}")
    elif ignore_active_filter:
        logger.info("Health Check mode: Syncing ALL companies, bypassing active company filter.")
    else:
        active = get_active_companies(db)
        if active == ["__NONE__"]:
            targets = []
            logger.info("Syncing 0 companies (explicitly disabled all).")
        elif active:
            targets = [t for t in targets if t.get("company") in active]
            logger.info(f"Syncing {len(targets)} selected companies: {active}")
        else:
            chosen = set(default_sync_companies(db, targets))
            targets = [t for t in targets if t.get("company") in chosen]
            logger.info(f"No companies selected yet: syncing a curated default of {len(targets)}. Pick more under Portals.")

    # Filter out BLOCKED targets for cooldown
    from backend.core.health_manager import is_provider_blocked, update_health
    filtered_targets = []
    for t in targets:
        company = t.get("company")
        if not target_name and is_provider_blocked(db, company):
            logger.warning(f"[{company}] Skipping target due to 24-hour BLOCKED cooldown.")
            # SKIPPED, not FAILED: this target never ran, so it must not count as a failure
            # in health state or target-health stats (see health_manager.update_health).
            company_logs.append({"company": company, "status": "SKIPPED", "jobs_found": 0, "message": "BLOCKED (Cooldown active)"})
        else:
            filtered_targets.append(t)
            
    targets = filtered_targets

    total_targets = len(targets)
    for idx, target in enumerate(targets):
        if task_manager.is_cancelled(task_id):
            logger.info(f"API Sync {task_id} stopped. Halting.")
            break

        company = target.get("company", "Unknown")
        logger.info(f"[{company}] Syncing via {target.get('provider') or 'auto-detect'}...")
        
        # Stream UI update
        task_manager.update_task(task_id, description=f"Walking {company}...", progress=int((idx / total_targets) * 100) if total_targets > 0 else 100)
        
        process_universal_api(db, target, keywords, locations, new_jobs, company_logs, filter_rules=filter_rules)

        if company_logs and company_logs[-1].get("company") == company:
            status = company_logs[-1].get("status")
            links_found = company_logs[-1].get("jobs_found", 0)
            logger.info(f"[{company}] Done → {status}, {links_found} raw links pulled")

        if new_jobs:
            if commit_jobs(db, new_jobs):
                all_new_jobs.extend(new_jobs)
            else:
                # Don't count these as "found" — they were never actually persisted,
                # and bulk_evaluate_jobs would just silently skip them anyway.
                company_logs.append({"company": "Database commit", "status": "FAILED", "jobs_found": 0, "message": f"Failed to commit {len(new_jobs)} scraped job(s) to the database."})
            new_jobs.clear()

    total_raw = sum(log.get("jobs_found", 0) for log in company_logs)
    if task_manager.is_cancelled(task_id):
        logger.info(f"API Sync {task_id} stopped.")
    else:
        task_manager.update_task(task_id, description=f"Walked {total_raw} portal listings, found {len(all_new_jobs)} new matching roles.", progress=100)
        task_manager.complete_task(task_id, success=True)
    return all_new_jobs, company_logs
