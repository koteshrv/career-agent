import logging
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from backend.database import schemas
from backend.database import crud
from backend.services import scheduler
from backend.core import auth
from backend.database import models
from backend.database.database import get_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/settings", tags=["Settings"])

@router.get("", response_model=schemas.Settings)
def get_settings(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return crud.get_settings(db, current_user.id)
def get_settings(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return crud.get_settings(db)

@router.put("", response_model=schemas.Settings)
def update_settings(settings: schemas.SettingsBase, db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    updated = crud.update_settings(db, current_user.id, settings)
def update_settings(settings: schemas.SettingsBase, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    updated = crud.update_settings(db, settings)

    # Update logging level dynamically
    new_level = logging.DEBUG if getattr(updated, "debug_logging_enabled", False) else logging.INFO
    root_logger = logging.getLogger()
    root_logger.setLevel(new_level)
    for handler in root_logger.handlers:
        handler.setLevel(new_level)

    if "cron_schedule" in settings.model_dump(exclude_unset=True):
        scheduler.reschedule(updated.cron_schedule, current_user.id)
        scheduler.reschedule(updated.cron_schedule)
    return updated

@router.get("/usage")
def get_usage(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    settings = crud.get_settings(db, current_user.id)
def get_usage(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    settings = crud.get_settings(db)
    total = (settings.total_prompt_tokens or 0) + (settings.total_candidate_tokens or 0)
    # Mocking the rolling window data based on lifetime totals for demonstration
    return {
        "window5h": {"tokens": int(total * 0.1), "messages": 0},
        "window7d": {"tokens": int(total * 0.6), "messages": 0}
    }
