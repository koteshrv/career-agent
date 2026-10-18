import json
import shutil
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from sqlalchemy.orm import Session
import logging

from backend.database import crud
from backend.database import schemas
from backend.core import auth
from backend.database import models
from backend.services import ai_agent as agent
from backend.database.database import get_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/resumes", tags=["Resumes"])

@router.get("")
def get_resumes(current_user = Depends(auth.get_current_user)):
    return {"resumes": agent.list_resumes()}

@router.delete("/{name}")
def remove_resume(name: str, current_user = Depends(auth.get_current_user)):
    if not agent.delete_resume(name):
        raise HTTPException(status_code=404, detail="Resume not found")
    return {"deleted": name, "resumes": agent.list_resumes()}

def _str_list(value) -> list:
    """Clean, de-duplicated list of non-empty strings from model output."""
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(v.strip() for v in value if isinstance(v, str) and v.strip()))

@router.post("/upload")
async def upload_resume(file: UploadFile = File(...), name: str = Form(None), db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    """The one resume upload path (/api/onboarding/upload-resume is an alias): saves
    the file, runs the intake through the current ai_mode, writes the profile into
    the Settings fields the scraper filter reads, and completes onboarding."""
    orig = agent.safe_resume_name(file.filename or "")
    ext = Path(orig).suffix.lower()
    if ext not in agent.ALLOWED_RESUME_EXT:
        raise HTTPException(status_code=400, detail="Only .pdf, .tex, .txt and .md files are supported.")

    # The intake runs on the configured provider and nothing else, so refuse
    # before saving anything when that provider can't run (the wizard does AI first).
    settings = crud.get_settings(db)
    problem = agent.ai_config_problem(settings)
    if problem:
        raise HTTPException(status_code=400, detail=f"Choose an AI provider first: {problem}.")

    if name and name.strip():
        target = agent.safe_resume_name(name.strip())
        if not target.lower().endswith(agent.ALLOWED_RESUME_EXT):
            target += ext
    else:
        target = orig

    file_path = agent._resumes_dir() / target
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    resume_text = agent.extract_resume_text(target)
    profile = {"target_roles": [], "keywords": [], "excludes": [], "locations": []}
    update = schemas.SettingsBase(onboarding_completed=True, resume_text=resume_text or None)
    warning = None
    if not resume_text:
        warning = "Resume uploaded, but no text could be extracted from it (scanned PDF?)."
    else:
        try:
            onboard_data = agent.onboard_resume(resume_text, settings=settings)
            profile = {k: _str_list(onboard_data.get(k)) for k in profile}
            # Only overwrite what the AI actually found; an empty list keeps the user's value.
            if profile["target_roles"]:
                update.target_roles = json.dumps(profile["target_roles"])
            if profile["excludes"]:
                update.excludes = json.dumps(profile["excludes"])
            if profile["keywords"]:
                update.extracted_keywords = json.dumps(profile["keywords"])
                update.search_keywords = json.dumps(profile["keywords"])
            if profile["locations"]:
                try:
                    prefs = json.loads(settings.location_prefs or "{}")
                except ValueError:
                    prefs = {}
                prefs = prefs if isinstance(prefs, dict) else {}
                prefs["include"] = ", ".join(profile["locations"])
                update.location_prefs = json.dumps(prefs)
            for field in ("base_salary_expectations", "profile_narrative"):
                if onboard_data.get(field):
                    setattr(update, field, str(onboard_data[field]))
        except Exception as e:
            # Upload succeeded, profile extraction did not — report it rather
            # than leaving the user to wonder why nothing changed.
            logger.error(f"Failed to extract keywords: {e}")
            warning = f"Resume uploaded, but the AI could not extract keywords/target roles: {e}"
    crud.update_settings(db, update)

    return {"message": "Resume uploaded successfully", "resumes": agent.list_resumes(), "warning": warning, "profile": profile}
