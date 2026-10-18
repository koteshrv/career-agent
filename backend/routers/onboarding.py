from fastapi import APIRouter, Depends, UploadFile, File, Form
from sqlalchemy.orm import Session
from backend.database.database import get_db
from backend.database import crud, models
from backend.core.auth import get_current_user
from backend.routers import resumes
from backend.services import ai_agent as agent
import json
import logging

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/onboarding", tags=["onboarding"])

@router.post("/upload-resume")
async def upload_resume(
    file: UploadFile = File(...),
    name: str = Form(None),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    """Alias of POST /api/resumes/upload; also keeps this route's old top-level keys."""
    res = await resumes.upload_resume(file=file, name=name, db=db, current_user=current_user)
    return {**res, "status": "success", "target_roles": res["profile"]["target_roles"], "excludes": res["profile"]["excludes"]}


@router.post("/skip")
def skip_onboarding(db: Session = Depends(get_db), current_user = Depends(get_current_user)):
    settings = db.query(models.Settings).first()
    if not settings:
        settings = models.Settings()
        db.add(settings)
    settings.onboarding_completed = True
    db.commit()
    return {"status": "success"}


from pydantic import BaseModel

class ProfileUpdate(BaseModel):
    target_roles: list[str] = None
    excludes: list[str] = None
    location_prefs: str = None

@router.put("/me")
def update_me(update: ProfileUpdate, db: Session = Depends(get_db), current_user = Depends(get_current_user)):
    settings = db.query(models.Settings).first()
    if not settings:
        settings = models.Settings()
        db.add(settings)
    if update.target_roles is not None:
        settings.target_roles = json.dumps(update.target_roles)
    if update.excludes is not None:
        settings.excludes = json.dumps(update.excludes)
    if update.location_prefs is not None:
        settings.location_prefs = update.location_prefs
    db.commit()
    return {"status": "success"}

@router.get("/me")
def get_me(db: Session = Depends(get_db), current_user = Depends(get_current_user)):
    settings = crud.get_settings(db)  # decrypted, created if missing
    ai_problem = agent.ai_config_problem(settings)
    return {
        "id": 1,
        "email": "local@careeragent.internal",
        "onboarding_completed": bool(settings.onboarding_completed),
        "has_resume": bool(agent.list_resumes()),
        "has_ai_key": ai_problem is None,
        # Why the configured provider can't run, for the wizard's provider check to show as-is.
        "ai_problem": ai_problem,
        "target_roles": json.loads(settings.target_roles) if settings.target_roles else [],
        "excludes": json.loads(settings.excludes) if settings.excludes else [],
        "location_prefs": settings.location_prefs,
    }
