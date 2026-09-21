from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from sqlalchemy.orm import Session
from typing import List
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
def read_jobs(skip: int = 0, limit: int = 100, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    jobs = crud.get_jobs(db, current_user.id, skip=skip, limit=limit)
    return jobs

@router.delete("")
def clear_jobs(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    count = crud.delete_all_jobs(db, current_user.id)
    return {"deleted": count}

@router.post("/bulk-status")
def bulk_status(req: schemas.BulkStatusRequest, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    count = crud.bulk_update_status(db, current_user.id, req.ids, req.status)
    return {"updated": count}

@router.post("/bulk-delete")
def bulk_delete(req: schemas.BulkIdsRequest, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    count = crud.bulk_delete_jobs(db, current_user.id, req.ids)
    return {"deleted": count}

@router.post("/bulk-evaluate")
def bulk_evaluate(
    req: schemas.BulkIdsRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user)
):
    if not req.ids:
        raise HTTPException(status_code=400, detail="No job IDs provided")

    resume_text = agent.extract_resume_text(current_user.id)
    if not resume_text:
        raise HTTPException(
            status_code=400,
            detail="No resume found. Please upload a resume (.pdf or .tex) in Settings before running AI evaluation."
        )

    db_jobs = db.query(models.Job).filter(
        models.Job.user_id == current_user.id,
        models.Job.id.in_(req.ids)
    ).all()

    if not db_jobs:
        raise HTTPException(status_code=404, detail="No matching jobs found")

    job_payloads = [{"url": j.url} for j in db_jobs if j.url]
    if not job_payloads:
        raise HTTPException(status_code=400, detail="Selected jobs do not have valid URLs")

    from backend.services.api_engine import bulk_evaluate_jobs

    def _run_bg_evaluation(user_id: int, payload: list):
        from backend.database.database import SessionLocal
        bg_db = SessionLocal()
        try:
            bulk_evaluate_jobs(bg_db, user_id, payload)
        finally:
            bg_db.close()

    background_tasks.add_task(_run_bg_evaluation, current_user.id, job_payloads)
    return {"status": "queued", "count": len(job_payloads)}

@router.delete("/trash/empty")
def empty_trash(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    count = crud.empty_trash(db, current_user.id)
    return {"deleted": count}

@router.delete("/{job_id}")
def remove_job(job_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    if not crud.delete_job(db, current_user.id, job_id):
        raise HTTPException(status_code=404, detail="Job not found")
    return {"deleted": 1}

@router.put("/{job_id}", response_model=schemas.Job)
def update_job(job_id: int, job_update: schemas.JobUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    db_job = crud.update_job_status(db, current_user.id, job_id, job_update)
    if db_job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return db_job

@router.post("/{job_id}/fetch-jd")
@router.post("/{job_id}/fetch-description")
async def fetch_jd(job_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    db_job = crud.get_job(db, current_user.id, job_id)
    if not db_job:
        raise HTTPException(status_code=404, detail="Job not found")

    if not db_job.url:
        raise HTTPException(status_code=400, detail="Job has no URL")

    results = await process_jobs({db_job.url: None})
    res_data = results.get(db_job.url, {})
    description = res_data.get("text", "").strip()

    if not description or len(description) < 60:
        logger.info(f"Fast fetch got < 60 chars for {db_job.url}. Falling back to headless Playwright session...")
        from backend.services.browser_fetcher import fetch_jds_with_playwright
        pw_results = await fetch_jds_with_playwright([db_job.url])
        pw_text = pw_results.get(db_job.url, "").strip()
        if pw_text:
            description = pw_text

    if not description or len(description) < 60:
        raise HTTPException(
            status_code=422,
            detail=f"Could not extract full description from {db_job.company} (page appears to be login-protected or blocked). Please paste the JD manually into the text box."
        )

    fingerprint = res_data.get("fingerprint")
    if fingerprint and not db_job.fingerprint:
        db_job.fingerprint = fingerprint

    user_excludes = []
    if current_user.excludes:
        try:
            import json
            ex = json.loads(current_user.excludes)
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

    db_job = crud.update_job_status(db, current_user.id, job_id, schemas.JobUpdate(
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
async def test_global_search(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    settings = crud.get_settings(db, current_user.id)
    if not settings.global_search_enabled:
        raise HTTPException(status_code=400, detail="Global Search is not enabled.")
        
    titles = [t.strip() for t in settings.global_search_titles.split(",")] if settings.global_search_titles else []
    locations = [l.strip() for l in settings.global_search_locations.split(",")] if settings.global_search_locations else []
    
    # Run the scan (limit to 5 companies per ATS for a quick test)
    jobs = await global_scanner.run_global_scan(titles, locations, limit_per_ats=5)
    
    return {"status": "success", "found_jobs": len(jobs), "sample": jobs[:5]}

from pydantic import BaseModel
class ExtractUrlRequest(BaseModel):
    url: str

@router.post("/extract")
async def extract_job_from_url(req: ExtractUrlRequest, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    """Generic fallback scraper: process-jobs.mjs + AI extraction (no browser)."""
    results = await process_jobs({req.url: None})
    compact_text = results.get(req.url, {}).get("text", "")

    if not compact_text or len(compact_text) < 60:
        from backend.services.browser_fetcher import fetch_jds_with_playwright
        pw_results = await fetch_jds_with_playwright([req.url])
        compact_text = pw_results.get(req.url, "")

    settings = crud.get_settings(db, current_user.id)
    api_key = settings.gemini_api_key
    model_name = settings.gemini_model
    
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
    response = await asyncio.to_thread(agent._generate, prompt, api_key, model_name, current_user.id)
    
    import re
    cleaned_text = response.strip()
    if cleaned_text.startswith("```json"):
        cleaned_text = cleaned_text[7:]
    elif cleaned_text.startswith("```"):
        cleaned_text = cleaned_text[3:]
    if cleaned_text.endswith("```"):
        cleaned_text = cleaned_text[:-3]
        
    try:
        import json
        data = json.loads(cleaned_text.strip())
        return data
    except Exception as e:
        logger.error(f"Failed to parse extraction: {e}")
        return {"title": "Unknown Title", "description": compact_text}

