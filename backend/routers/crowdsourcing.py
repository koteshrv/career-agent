"""Crowdsourcing endpoints. Proxies to the public career-agent-api.
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session
import requests

from backend.core import auth
from backend.services import crowdsourcing
from backend.database.database import get_db
from backend.core.config import config

router = APIRouter(prefix="/api/crowdsource", tags=["Crowdsourcing"])
CROWDSOURCE_API_URL = config["crowdsource_api_url"] or "https://api.careeragent.fyi"

@router.post("/push")
def trigger_push(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return crowdsourcing.push_jobs(db, current_user.id)

@router.post("/pull")
def trigger_pull(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return crowdsourcing.pull_jobs(db, current_user.id)

@router.get("/companies")
def get_companies(q: str = "", limit: int = 100, offset: int = 0, current_user = Depends(auth.get_current_user)):
    try:
        resp = requests.get(
            f"{CROWDSOURCE_API_URL}/v1/companies",
            params={"q": q, "limit": limit, "offset": offset},
            timeout=10,
        )
        if resp.status_code == 200:
            return resp.json()
        return {"companies": [], "error": resp.text}
    except Exception as e:
        return {"companies": [], "error": str(e)}

class ReportRequest(BaseModel):
    job_id: str
    reason: str

@router.post("/report")
def report_job(req: ReportRequest):
    return crowdsourcing.report_job(req.job_id, req.reason)
