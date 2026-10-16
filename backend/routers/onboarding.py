from fastapi import APIRouter, Depends, UploadFile, File, HTTPException
from sqlalchemy.orm import Session
from backend.database.database import get_db
from backend.database import models
from backend.core.auth import get_current_user
import PyPDF2
import json
import logging
import os
import re

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/onboarding", tags=["onboarding"])

@router.post("/upload-resume")
async def upload_resume(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user)
):
    text = ""
    if file.filename.endswith(".pdf"):
        try:
            reader = PyPDF2.PdfReader(file.file)
            for page in reader.pages:
                text += page.extract_text() + "\n"
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Failed to parse PDF: {str(e)}")
    elif file.filename.endswith(".txt") or file.filename.endswith(".md") or file.filename.endswith(".tex"):
        content = await file.read()
        text = content.decode("utf-8")
    else:
        raise HTTPException(status_code=400, detail="Only PDF, TXT, MD, and TEX files are supported for onboarding")

    settings = db.query(models.Settings).first()
    if not settings:
        settings = models.Settings()
        db.add(settings)
    
    from backend.services.ai_agent import onboard_resume
    
    extracted_roles = []
    extracted_excludes = []
    warning = None

    try:
        model_name = settings.gemini_model if settings else None
        api_key = settings.gemini_api_key if settings else None

        parsed = onboard_resume(text[:4000], api_key, model_name)
        extracted_roles = parsed.get("target_roles", parsed.get("roles", []))
        extracted_excludes = parsed.get("excludes", [])
    except Exception as e:
        # The resume itself is still saved, but the profile fields were NOT
        # extracted — say so instead of handing back a silent default.
        logger.error(f"Resume profile extraction failed: {e}")
        warning = f"Resume saved, but the AI could not extract your profile: {e}"

    if not extracted_roles:
        extracted_roles = ["Software Engineer"]

    settings.resume_text = text
    settings.target_roles = json.dumps(list(set(extracted_roles)))
    settings.excludes = json.dumps(list(set(extracted_excludes)))
    settings.onboarding_completed = True
    db.commit()
    
    return {
        "status": "success",
        "target_roles": extracted_roles,
        "excludes": extracted_excludes,
        "warning": warning,
    }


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
    settings = db.query(models.Settings).first()
    target_roles = json.loads(settings.target_roles) if (settings and settings.target_roles) else []
    excludes = json.loads(settings.excludes) if (settings and settings.excludes) else []
    location_prefs = settings.location_prefs if settings else None
    onboarding_completed = settings.onboarding_completed if settings else False
    return {
        "id": 1,
        "email": "local@careeragent.internal",
        "onboarding_completed": onboarding_completed,
        "target_roles": target_roles,
        "excludes": excludes,
        "location_prefs": location_prefs
    }
