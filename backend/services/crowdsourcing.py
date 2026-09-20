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


def _push_batch(jobs: list, label: str = "") -> dict:
    """Push a single batch (≤1000 jobs) to the API. Returns the response dict or error."""
    try:
        resp = requests.post(
            f"{CROWDSOURCE_API_URL}/v1/jobs",
            json={"jobs": jobs},
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        if resp.status_code == 200:
            return resp.json()
        logger.warning(f"[Crowdsource]{label} Push rejected ({resp.status_code}): {resp.text[:200]}")
        return {"error": f"HTTP {resp.status_code}", "jobs_accepted": 0, "invalid_skipped": len(jobs)}
    except Exception as e:
        logger.warning(f"[Crowdsource]{label} Push failed: {e}")
        return {"error": str(e), "jobs_accepted": 0, "invalid_skipped": 0}


def push_jobs(db: Session, user_id: int) -> dict:
    """Push all locally unpushed DB jobs to the crowdsource pool (batches of 1000)."""
    task_id = task_manager.start_task("Crowdsource Push", "Uploading local jobs...", user_id)

    settings = crud.get_settings(db, user_id)
    if settings and getattr(settings, 'crowdsourcing_enabled', True) is False:
        task_manager.complete_task(task_id, success=False, error="Crowdsourcing disabled")
        return {"success": False, "skipped": True, "reason": "Crowdsourcing disabled in settings"}

    unpushed = crud.get_unpushed_jobs(db, user_id, limit=PUSH_BATCH_LIMIT)
    if not unpushed:
        task_manager.update_task(task_id, description="Nothing new to push.")
        task_manager.complete_task(task_id, success=True)
        return {"success": True, "skipped": False, "jobs_sent": 0, "message": "Nothing new to push."}

    jobs_payload = [
        {"company": j.company, "title": j.title, "location": j.location or "", "url": j.url}
        for j in unpushed
    ]

    result = _push_batch(jobs_payload, f" [user={user_id}]")

    # Mark as pushed regardless of outcome — prevents infinite retry on unsupported domains
    crud.mark_jobs_crowdsource_pushed(db, user_id, [j.id for j in unpushed])

    accepted = result.get("jobs_accepted", 0)
    logger.info(f"[Crowdsource] Pushed {len(unpushed)} jobs — {accepted} accepted.")
    task_manager.update_task(task_id, description=f"Pushed {len(unpushed)} jobs, {accepted} accepted.")
    task_manager.complete_task(task_id, success=True)
    return {"success": True, "skipped": False, "jobs_sent": len(unpushed), **result}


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

    total_accepted = 0
    total_skipped = 0
    for i in range(0, len(jobs_payload), PUSH_BATCH_LIMIT):
        chunk = jobs_payload[i:i + PUSH_BATCH_LIMIT]
        result = _push_batch(chunk, f" [{company} batch {i//PUSH_BATCH_LIMIT + 1}]")
        total_accepted += result.get("jobs_accepted", 0)
        total_skipped += result.get("invalid_skipped", 0)

    logger.info(f"[Crowdsource] {company}: pushed {len(jobs_payload)} raw jobs — {total_accepted} accepted, {total_skipped} skipped.")


def push_raw_jobs_async(company: str, raw_jobs: list) -> None:
    """Spawn a daemon thread to push raw jobs without blocking the scraper."""
    threading.Thread(target=push_raw_jobs, args=(company, raw_jobs), daemon=True).start()


def report_job(job_id: str, reason: str) -> dict:
    """Report a job to the crowdsource pool."""
    try:
        resp = requests.post(
            f"{CROWDSOURCE_API_URL}/v1/jobs/report",
            json={"job_id": job_id, "reason": reason},
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
        if resp.status_code == 200:
            return resp.json()
        logger.warning(f"[Crowdsource] Report rejected ({resp.status_code}): {resp.text[:200]}")
        return {"success": False, "reason": f"API returned {resp.status_code}"}
    except Exception as e:
        logger.warning(f"[Crowdsource] Report failed: {e}")
        return {"success": False, "reason": str(e)}
