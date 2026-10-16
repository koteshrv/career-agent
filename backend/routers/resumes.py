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

@router.post("/upload")
async def upload_resume(file: UploadFile = File(...), name: str = Form(None), db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    orig = agent.safe_resume_name(file.filename or "")
    ext = Path(orig).suffix.lower()
    if ext not in agent.ALLOWED_RESUME_EXT:
        raise HTTPException(status_code=400, detail="Only .pdf and .tex files are supported.")

    if name and name.strip():
        target = agent.safe_resume_name(name.strip())
        if not target.lower().endswith(agent.ALLOWED_RESUME_EXT):
            target += ext
    else:
        target = orig

    file_path = agent._resumes_dir() / target
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    settings = crud.get_settings(db)
    resume_text = agent.extract_resume_text(target)
    warning = None
    if resume_text and settings:
        try:
            import json
            model_to_use = settings.ai_mode if (settings.ai_mode and settings.ai_mode.startswith("cli_")) else settings.gemini_model
            onboard_data = agent.onboard_resume(
                resume_text,
                api_key=settings.gemini_api_key,
                model_name=model_to_use,
            )
            if onboard_data:
                crud.update_settings(db, schemas.SettingsBase(
                    extracted_keywords=json.dumps(onboard_data.get("keywords", [])),
                    target_roles=json.dumps(onboard_data.get("target_roles", [])),
                    base_salary_expectations=onboard_data.get("base_salary_expectations"),
                    profile_narrative=onboard_data.get("profile_narrative")
                ))
        except Exception as e:
            # Upload succeeded, profile extraction did not — report it rather
            # than leaving the user to wonder why nothing changed.
            logger.error(f"Failed to extract keywords: {e}")
            warning = f"Resume uploaded, but the AI could not extract keywords/target roles: {e}"

    return {"message": "Resume uploaded successfully", "resumes": agent.list_resumes(), "warning": warning}
