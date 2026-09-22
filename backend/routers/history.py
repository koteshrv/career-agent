from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from typing import List

from backend.database import schemas
from backend.database import crud
from backend.core import auth
from backend.database import models
from backend.database.database import get_db
from backend.services.api_engine import load_targets

router = APIRouter(tags=["History & Companies"])

@router.get("/api/history", response_model=List[schemas.SyncLog])
def get_history(limit: int = 50, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return crud.get_sync_logs(db, current_user.id, limit=limit)
def get_history(limit: int = 50, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return crud.get_sync_logs(db, limit=limit)

@router.delete("/api/history")
def clear_history(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    count = crud.delete_all_scraper_logs(db, current_user.id)
def clear_history(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    count = crud.delete_all_scraper_logs(db)
    return {"message": "History cleared", "deleted": count}

@router.get("/api/companies/health")
def get_companies_health(run_limit: int = 20, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return {"targets": crud.get_target_health(db, current_user.id, run_limit=run_limit)}
def get_companies_health(run_limit: int = 20, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return {"targets": crud.get_target_health(db, run_limit=run_limit)}

@router.get("/api/companies")
def get_companies():
    targets = load_targets()
    seen = set()
    companies = []
    for t in targets:
        name = t.get("company")
        if name and name not in seen:
            seen.add(name)
            companies.append({"name": name, "domain": t.get("domain") or "other"})
    return {"companies": companies}
