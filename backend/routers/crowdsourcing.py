"""Crowdsourcing endpoints — push only."""
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.core import auth
from backend.services import crowdsourcing
from backend.database.database import get_db

router = APIRouter(prefix="/api/crowdsource", tags=["Crowdsourcing"])

@router.post("/push")
def trigger_push(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return crowdsourcing.push_jobs(db, current_user.id)
    return crowdsourcing.push_jobs(db)

class ReportRequest(BaseModel):
    job_id: str
    reason: str

@router.post("/report")
def report_job(req: ReportRequest):
    return crowdsourcing.report_job(req.job_id, req.reason)
