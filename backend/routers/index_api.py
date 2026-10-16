"""The public job-index contract (`/v1/jobs`, `/v1/companies`, `/v1/countries`),
served from the local SQLite DB so the self-hosted web UI can read its own jobs.

Mounted under /api so the app's bearer-token middleware guards it; the web build
sets API_BASE_URL='/api' in self-hosted mode, which lines the paths up exactly.
Shapes match docs/SAAS_API_CONTRACT.md / web/src/lib/api.ts, plus match_score and
match_reason, which only a local instance has.
"""
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from backend.database import models
from backend.database.database import get_db

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["Local job index"])

# Jobs the feed never shows: deleted, and scraper false positives.
HIDDEN_STATUSES = ("TRASH", "FALSE_POSITIVE")
EXCERPT_CHARS = 2000


def _terms(raw: Optional[str]) -> list:
    return [t.strip() for t in (raw or "").split(",") if t.strip()]


def _iso(value) -> Optional[str]:
    """SQLite hands back naive datetimes; the columns are UTC, so say so."""
    if not isinstance(value, datetime):
        return None
    return value.isoformat() + ("Z" if value.tzinfo is None else "")


def _payload(job: models.Job, description: bool = False, excerpt: bool = False) -> dict:
    meta = None
    if job.structured_metadata:
        try:
            meta = json.loads(job.structured_metadata)
        except (ValueError, TypeError):
            meta = None
    text = job.description or job.raw_description or ""
    out = {
        "id": str(job.id),
        "company": job.company,
        "title": job.title,
        "location": job.location,
        "url": job.url,
        "apply_url": job.apply_url,
        "ats_provider": job.ats_provider,
        "workplace_type": job.workplace_type,
        "country_code": job.country_code or None,
        "employment_type": job.employment_type,
        "job_fingerprint": job.job_fingerprint,
        "structured_metadata": meta,
        "created_at": _iso(job.created_at) or _iso(job.last_verified_at),
        "posted_at": _iso(job.created_at),
        "last_verified_at": _iso(job.last_verified_at),
        "updated_at": _iso(job.updated_at),
        # Local-only: the AI evaluation stored on the row itself.
        "match_score": job.match_score,
        "match_reason": job.match_reason,
    }
    if description:
        out["description"] = text or None
    elif excerpt:
        out["excerpt"] = text[:EXCERPT_CHARS] or None
    return out


def _visible(db: Session):
    return db.query(models.Job).filter(models.Job.status.notin_(HIDDEN_STATUSES))


def _search(
    db: Session,
    q: Optional[str] = None,
    exclude: Optional[str] = None,
    company: Optional[str] = None,
    country: Optional[str] = None,
    workplace_type: Optional[str] = None,
    posted_within_days: int = 0,
):
    """Keywords are alternatives (any term matches title or company), exclusions drop titles."""
    query = _visible(db)
    terms = _terms(q)
    if terms:
        query = query.filter(
            or_(*[c for t in terms for c in (models.Job.title.ilike(f"%{t}%"), models.Job.company.ilike(f"%{t}%"))])
        )
    for term in _terms(exclude):
        query = query.filter(~models.Job.title.ilike(f"%{term}%"))
    if company:
        query = query.filter(func.lower(models.Job.company) == company.strip().lower())
    if country:
        query = query.filter(func.upper(models.Job.country_code) == country.strip().upper())
    if workplace_type:
        query = query.filter(func.lower(models.Job.workplace_type) == workplace_type.strip().lower())
    if posted_within_days > 0:
        cutoff = datetime.now(timezone.utc) - timedelta(days=posted_within_days)
        query = query.filter(models.Job.created_at >= cutoff)
    return query


@router.get("/jobs")
def list_jobs(
    q: Optional[str] = None,
    exclude: Optional[str] = None,
    company: Optional[str] = None,
    country: Optional[str] = None,
    workplace_type: Optional[str] = None,
    posted_within_days: int = 0,
    include: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    db: Session = Depends(get_db),
):
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    query = _search(db, q, exclude, company, country, workplace_type, posted_within_days)
    # Only the first page pays for the count; later pages infer has_more from the page size.
    total = query.count() if offset == 0 else None
    rows = query.order_by(models.Job.created_at.desc(), models.Job.id.desc()).offset(offset).limit(limit).all()
    excerpt = include == "excerpt"
    body = {
        "success": True,
        "jobs": [_payload(j, excerpt=excerpt) for j in rows],
        "limit": limit,
        "offset": offset,
        "has_more": (offset + len(rows) < total) if total is not None else len(rows) == limit,
    }
    if total is not None:
        body["total"] = total
    return body


@router.get("/jobs/{job_id}")
def read_job(job_id: str, db: Session = Depends(get_db)):
    if not job_id.isdigit():
        raise HTTPException(status_code=404, detail="Job not found")
    job = db.query(models.Job).filter(models.Job.id == int(job_id)).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return {"success": True, "job": _payload(job, description=True)}


class ReportRequest(BaseModel):
    job_id: str
    reason: str = "dead_link"
    details: Optional[str] = None


@router.post("/jobs/report")
def report_job(req: ReportRequest, db: Session = Depends(get_db)):
    """No crowd to report to on a local instance: hide the posting instead."""
    if not req.job_id.isdigit():
        raise HTTPException(status_code=404, detail="Job not found")
    job = db.query(models.Job).filter(models.Job.id == int(req.job_id)).first()
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    job.status = "IGNORED"
    job.match_reason = f"Reported as {req.reason}" + (f": {req.details}" if req.details else "")
    db.commit()
    return {"success": True}


@router.get("/companies")
def list_companies(limit: int = 50, offset: int = 0, db: Session = Depends(get_db)):
    limit = max(1, min(limit, 500))
    offset = max(0, offset)
    rows = (
        _visible(db)
        .with_entities(models.Job.company, func.count(models.Job.id).label("n"))
        .group_by(models.Job.company)
        .order_by(func.count(models.Job.id).desc())
        .all()
    )
    page = rows[offset : offset + limit]
    return {
        "success": True,
        "totals": {"companies": len(rows), "active_jobs": sum(r.n for r in rows)},
        "companies": [{"name": r.company, "job_count": r.n} for r in page],
        "total": len(rows),
        "limit": limit,
        "offset": offset,
        "has_more": offset + len(page) < len(rows),
    }


@router.get("/countries")
def list_countries(db: Session = Depends(get_db)):
    rows = (
        _visible(db)
        .with_entities(models.Job.country_code, func.count(models.Job.id).label("n"))
        .filter(models.Job.country_code.isnot(None), models.Job.country_code != "")
        .group_by(models.Job.country_code)
        .order_by(func.count(models.Job.id).desc())
        .all()
    )
    return {
        "success": True,
        "countries": [{"code": r.country_code, "name": r.country_code, "count": r.n} for r in rows],
    }
