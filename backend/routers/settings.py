import logging
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from backend.database import schemas
from backend.database import crud
from backend.services import scheduler, notifications
from backend.core import auth
from backend.database.database import get_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/settings", tags=["Settings"])

# Secrets are write-only over the API: GET/PUT responses carry MASK + the last 4
# chars, and a PUT that echoes a masked value back leaves the stored secret alone.
MASK = "********"


def _masked(s: schemas.Settings) -> schemas.Settings:
    for field in crud.ENCRYPTED_FIELDS:
        value = getattr(s, field, None)
        if value:
            setattr(s, field, MASK + (value[-4:] if len(value) > 8 else ""))
    return s


@router.get("", response_model=schemas.Settings)
def get_settings(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    return _masked(crud.get_settings(db))

@router.put("", response_model=schemas.Settings)
def update_settings(settings: schemas.SettingsBase, db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    for field in crud.ENCRYPTED_FIELDS:
        if (getattr(settings, field, None) or "").startswith(MASK):
            setattr(settings, field, None)  # echoed mask: keep the stored secret
    updated = crud.update_settings(db, settings)

    # Update logging level dynamically
    new_level = logging.DEBUG if getattr(updated, "debug_logging_enabled", False) else logging.INFO
    root_logger = logging.getLogger()
    root_logger.setLevel(new_level)
    for handler in root_logger.handlers:
        handler.setLevel(new_level)

    if "cron_schedule" in settings.model_dump(exclude_unset=True):
        scheduler.reschedule(updated.cron_schedule)
    return _masked(updated)

@router.post("/test-telegram")
def test_telegram(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    reason = notifications.send_test_message(db)
    if reason:
        raise HTTPException(status_code=400, detail=reason)
    return {"ok": True}

@router.get("/usage")
def get_usage(db: Session = Depends(get_db), current_user = Depends(auth.get_current_user)):
    settings = crud.get_settings(db)
    total = (settings.total_prompt_tokens or 0) + (settings.total_candidate_tokens or 0)
    # Mocking the rolling window data based on lifetime totals for demonstration
    return {
        "window5h": {"tokens": int(total * 0.1), "messages": 0},
        "window7d": {"tokens": int(total * 0.6), "messages": 0}
    }
