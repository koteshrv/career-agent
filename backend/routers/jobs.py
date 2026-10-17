from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from pydantic import BaseModel
from sqlalchemy.orm import Session
from typing import List, Optional
import logging
logger = logging.getLogger(__name__)
import asyncio

from backend.database import schemas
from backend.database import crud
from backend.core import auth
from backend.database import models
from backend.database.database import get_db
from backend.services.common import process_jobs
from backend.services import ai_agent as agent

router = APIRouter(prefix="/api/jobs", tags=["Jobs"])

@router.get("", response_model=List[schemas.Job])
def read_jobs(skip: int = 0, limit: int = 100, status: str = None, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    """`status` is a comma-separated allow-list, e.g. the pipeline's SAVED,APPLIED,…"""
    statuses = [s.strip().upper() for s in status.split(",") if s.strip()] if status else None
    jobs = crud.get_jobs(db, skip=skip, limit=limit, statuses=statuses)
    return jobs

class ManualJob(BaseModel):
    company: str
    title: str
    url: Optional[str] = None
    location: Optional[str] = None
    status: Optional[str] = "SAVED"
    notes: Optional[str] = None

@router.post("", response_model=schemas.Job)
def create_job(job: ManualJob, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    """A job the user added by hand (not from a scraper): tagged so deleting it is safe."""
    from backend.services.common import record_job
    import time
    url = (job.url or "").strip() or f"local://manual/{int(time.time() * 1000)}"
    db_job = record_job(db, company=job.company, title=job.title, url=url, location=job.location or "")
    db_job.status = job.status or "SAVED"
    db_job.external_id = db_job.external_id or "manual"
    if job.notes:
        db_job.notes = job.notes
    db.commit()
    db.refresh(db_job)
    return db_job

@router.delete("")
def clear_jobs(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    count = crud.delete_all_jobs(db)
    return {"deleted": count}

@router.post("/bulk-status")
def bulk_status(req: schemas.BulkStatusRequest, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    count = crud.bulk_update_status(db, req.ids, req.status)
    return {"updated": count}

@router.post("/bulk-delete")
def bulk_delete(req: schemas.BulkIdsRequest, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    count = crud.bulk_delete_jobs(db, req.ids)
    return {"deleted": count}

@router.post("/bulk-evaluate")
def bulk_evaluate(
    req: schemas.BulkIdsRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user = Depends(auth.get_current_user)
):
    if not req.ids:
        raise HTTPException(status_code=400, detail="No job IDs provided")

    resume_text = agent.extract_resume_text()
    if not resume_text:
        raise HTTPException(
            status_code=400,
            detail="No resume found. Please upload a resume (.pdf or .tex) in Settings before running AI evaluation."
        )

    db_jobs = db.query(models.Job).filter(
        models.Job.id.in_(req.ids)
    ).all()

    if not db_jobs:
        raise HTTPException(status_code=404, detail="No matching jobs found")

    job_payloads = [{"url": j.url} for j in db_jobs if j.url]
    if not job_payloads:
        raise HTTPException(status_code=400, detail="Selected jobs do not have valid URLs")

    from backend.services.api_engine import bulk_evaluate_jobs

    def _run_bg_evaluation(payload: list):
        from backend.database.database import SessionLocal
        bg_db = SessionLocal()
        try:
            bulk_evaluate_jobs(bg_db, payload)
        finally:
            bg_db.close()

    background_tasks.add_task(_run_bg_evaluation, job_payloads)
    return {"status": "queued", "count": len(job_payloads)}

@router.delete("/trash/empty")
def empty_trash(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    count = crud.empty_trash(db)
    return {"deleted": count}

@router.delete("/{job_id}")
def remove_job(job_id: int, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    if not crud.delete_job(db, job_id):
        raise HTTPException(status_code=404, detail="Job not found")
    return {"deleted": 1}

@router.put("/{job_id}", response_model=schemas.Job)
def update_job(job_id: int, job_update: schemas.JobUpdate, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    db_job = crud.update_job_status(db, job_id, job_update)
    if db_job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return db_job

@router.post("/{job_id}/fetch-jd")
@router.post("/{job_id}/fetch-description")
async def fetch_jd(job_id: int, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    db_job = crud.get_job(db, job_id)
    if not db_job:
        raise HTTPException(status_code=404, detail="Job not found")

    if not db_job.url:
        raise HTTPException(status_code=400, detail="Job has no URL")

    # Every candidate text is judged by jd_quality.assess (as the seeder does):
    # a cookie banner, login wall, WAF interstitial or "job closed" page used to
    # be saved as the description whenever it reached 60 characters.
    from backend.services.jd_quality import assess
    title, company = db_job.title or "", db_job.company or ""
    results = await process_jobs({db_job.url: None})
    res_data = results.get(db_job.url, {})
    description = (res_data.get("text") or "").strip()
    quality = assess(description, title, company)

    if not quality["ok"] and not quality["closed"]:
        logger.info(f"Fast fetch gave no usable JD ({quality['reason']}) for {db_job.url}. Falling back to headless Playwright session...")
        # Owner decision pending: browser_fetcher applies playwright_stealth.
        from backend.services.browser_fetcher import fetch_jds_with_playwright
        pw_results = await fetch_jds_with_playwright([db_job.url])
        pw_text = pw_results.get(db_job.url, "").strip()
        pw_quality = assess(pw_text, title, company)
        if pw_quality["ok"] or pw_quality["closed"]:
            description, quality = pw_text, pw_quality

    if quality["closed"]:
        raise HTTPException(
            status_code=410,
            detail=f"This {db_job.company} posting appears to be closed or no longer available."
        )
    if not quality["ok"]:
        raise HTTPException(
            status_code=422,
            detail=f"Could not extract a usable description from {db_job.company} ({quality['reason']}: the page may be login-protected, blocked, or still loading). Please paste the JD manually into the text box."
        )

    fingerprint = res_data.get("fingerprint")
    if fingerprint and not db_job.fingerprint:
        db_job.fingerprint = fingerprint

    settings = crud.get_settings(db)
    user_excludes = []
    if settings and settings.excludes:
        try:
            import json
            ex = json.loads(settings.excludes)
            if isinstance(ex, list):
                user_excludes = [e.strip() for e in ex if isinstance(e, str) and e.strip()]
        except Exception:
            pass

    from backend.services.common import check_jd_content
    passed, dealbreaker = check_jd_content(description, user_excludes)

    new_status = db_job.status
    reason = db_job.match_reason
    if not passed:
        new_status = "IGNORED"
        reason = f"Excluded by JD content filter (dealbreaker '{dealbreaker}' found in job description)."
        logger.info(f"fetch_jd for job {job_id} ({db_job.company}) hit dealbreaker '{dealbreaker}'. Marking as IGNORED.")

    db_job = crud.update_job_status(db, job_id, schemas.JobUpdate(
        description=description,
        status=new_status,
        match_reason=reason
    ))
    logger.info(f"fetch_jd for job {job_id} ({db_job.company}) succeeded: {len(description)} chars saved (content_passed={passed})")
    return {
        "description": description,
        "content_passed": passed,
        "dealbreaker": dealbreaker,
        "status": new_status,
        "match_reason": reason
    }

from backend.services import global_scanner

@router.post("/global-search-test")
async def test_global_search(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    settings = crud.get_settings(db)
    if not settings.global_search_enabled:
        raise HTTPException(status_code=400, detail="Global Search is not enabled.")
        
    titles = [t.strip() for t in settings.global_search_titles.split(",")] if settings.global_search_titles else []
    locations = [l.strip() for l in settings.global_search_locations.split(",")] if settings.global_search_locations else []
    
    jobs = await global_scanner.run_global_scan(titles, locations, limit_per_ats=5)
    
    return {"status": "success", "found_jobs": len(jobs), "sample": jobs[:5]}

class ExtractUrlRequest(BaseModel):
    url: str

@router.post("/extract")
async def extract_job_from_url(req: ExtractUrlRequest, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    """Generic fallback scraper: process-jobs.mjs + AI extraction (no browser)."""
    results = await process_jobs({req.url: None})
    compact_text = results.get(req.url, {}).get("text", "")

    if not compact_text or len(compact_text) < 60:
        from backend.services.browser_fetcher import fetch_jds_with_playwright
        pw_results = await fetch_jds_with_playwright([req.url])
        compact_text = pw_results.get(req.url, "")

    settings = crud.get_settings(db)
    api_key = settings.gemini_api_key if settings else None
    model_name = settings.gemini_model if settings else None
    
    prompt = f"""You are a web scraper. I am providing you the visible text of a web page that contains a job posting.
Extract the job title and the full job description.

Respond ONLY with a JSON object containing exactly these two keys:
1. "title": The job title.
2. "description": The full job description text.

Web Page Text:
---
{compact_text}
---
"""
    response = await asyncio.to_thread(agent._generate, prompt, api_key, model_name)

    # Local CLI providers wrap their JSON in prose, which naive fence-stripping
    # leaves behind; extract_json() finds the first balanced value instead.
    try:
        return agent.extract_json(response)
    except ValueError as e:
        logger.error(f"Failed to parse extraction: {e}")
        return {"title": "Unknown Title", "description": compact_text}
