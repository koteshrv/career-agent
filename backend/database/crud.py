import json
from sqlalchemy.orm import Session
from backend.database import models
from backend.database import schemas
from backend.core.crypto import encrypt_value, decrypt_value
from datetime import datetime, timedelta, timezone

def get_jobs(db: Session, *args, **kwargs):
    skip = kwargs.get("skip", 0)
    limit = kwargs.get("limit", 100)
    statuses = kwargs.get("statuses")
    query = db.query(models.Job).filter(models.Job.status != 'FALSE_POSITIVE')
    if statuses:
        query = query.filter(models.Job.status.in_(statuses))
    return (
        query
        .order_by(models.Job.created_at.desc())
        .offset(skip).limit(limit).all()
    )

def get_job(db: Session, *args, **kwargs):
    job_id = kwargs.get("job_id") or args[-1]
    return db.query(models.Job).filter(models.Job.id == job_id).first()

def log_follow_up(db: Session, *args, **kwargs):
    """Records that the user actually followed up (emailed, called, etc.) — the
    only thing that ever advances the cadence; a snooze does not count as one."""
    job_id = kwargs.get("job_id") or args[-1]
    db_job = get_job(db, job_id=job_id)
    if not db_job:
        return None
    db_job.last_follow_up_at = datetime.now(timezone.utc)
    db_job.follow_up_count = (db_job.follow_up_count or 0) + 1
    db_job.follow_up_snoozed_until = None
    db.commit()
    db.refresh(db_job)
    return db_job

def snooze_follow_up(db: Session, *args, **kwargs):
    """Pushes the next due date to `until` without counting as a real follow-up."""
    until = kwargs.get("until") or args[-1]
    job_id = kwargs.get("job_id") or args[-2]
    db_job = get_job(db, job_id=job_id)
    if not db_job:
        return None
    db_job.follow_up_snoozed_until = until
    db.commit()
    db.refresh(db_job)
    return db_job

def update_job_status(db: Session, *args, **kwargs):
    job_update = kwargs.get("job_update")
    if not job_update:
        for a in reversed(args):
            if isinstance(a, schemas.JobUpdate):
                job_update = a
                break
    job_id = kwargs.get("job_id")
    if not job_id:
        int_args = [a for a in args if isinstance(a, int)]
        job_id = int_args[-1] if int_args else None

    db_job = get_job(db, job_id=job_id)
    if db_job:
        update_data = job_update.model_dump(exclude_unset=True) if job_update else {}
        for key, value in update_data.items():
            setattr(db_job, key, value)
        db.commit()
        db.refresh(db_job)
    return db_job

def delete_job(db: Session, *args, **kwargs) -> bool:
    job_id = kwargs.get("job_id") or args[-1]
    db_job = get_job(db, job_id=job_id)
    if db_job:
        db.delete(db_job)
        db.commit()
        return True
    return False

def delete_all_jobs(db: Session, *args, **kwargs) -> int:
    count = db.query(models.Job).delete()
    db.commit()
    return count

def empty_trash(db: Session, *args, **kwargs) -> int:
    count = db.query(models.Job).filter(models.Job.status == "TRASH").delete()
    db.commit()
    return count

def clean_old_trash(db: Session, retention_days: int = 30, *args, **kwargs) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    count = (
        db.query(models.Job)
        .filter(models.Job.status == "TRASH", models.Job.updated_at < cutoff)
        .delete()
    )
    db.commit()
    return count

def bulk_update_status(db: Session, *args, **kwargs) -> int:
    status = kwargs.get("status") or args[-1]
    ids = kwargs.get("ids") or args[-2]
    count = db.query(models.Job).filter(
        models.Job.id.in_(ids)
    ).update({models.Job.status: status}, synchronize_session=False)
    db.commit()
    return count

def bulk_delete_jobs(db: Session, *args, **kwargs) -> int:
    ids = kwargs.get("ids") or args[-1]
    count = db.query(models.Job).filter(
        models.Job.id.in_(ids)
    ).delete(synchronize_session=False)
    db.commit()
    return count

ENCRYPTED_FIELDS = {
    "telegram_bot_token", "gemini_api_key",
    "openai_api_key", "anthropic_api_key", "grok_api_key",
    "career_agent_cloud_token", "cerebras_api_key",
}

def get_settings(db: Session, user_id: any = None):
    settings = db.query(models.Settings).first()
    if not settings:
        settings = models.Settings()
        db.add(settings)
        db.commit()
        db.refresh(settings)

    decrypted = schemas.Settings.model_validate(settings)
    for field in ENCRYPTED_FIELDS:
        value = getattr(decrypted, field, None)
        if value:
            setattr(decrypted, field, decrypt_value(value))
    return decrypted

def update_settings(db: Session, settings_or_user_id: any, settings: schemas.SettingsBase = None, user_id: any = None):
    actual_settings = settings if isinstance(settings_or_user_id, int) else settings_or_user_id
    db_settings = db.query(models.Settings).first()
    if not db_settings:
        db_settings = models.Settings()
        db.add(db_settings)

    provided = actual_settings.model_dump(exclude_unset=True) if actual_settings else {}
    for key, value in provided.items():
        if value is None:
            continue
        if key in ENCRYPTED_FIELDS:
            value = encrypt_value(value)
        setattr(db_settings, key, value)

    db.commit()
    db.refresh(db_settings)
    return get_settings(db)

def get_unpushed_jobs(db: Session, limit: int = 1000, user_id: any = None) -> list:
    """Jobs never yet pushed to the crowdsourcing API."""
    return (
        db.query(models.Job)
        .filter(models.Job.crowdsource_pushed_at.is_(None))
        .order_by(models.Job.id.asc())
        .limit(limit)
        .all()
    )

def mark_jobs_crowdsource_pushed(db: Session, *args, **kwargs) -> None:
    job_ids = kwargs.get("job_ids") or args[-1]
    if not job_ids:
        return
    db.query(models.Job).filter(
        models.Job.id.in_(job_ids)
    ).update({models.Job.crowdsource_pushed_at: datetime.now(timezone.utc)}, synchronize_session=False)
    db.commit()

def has_running_sync(db: Session, user_id: any = None) -> bool:
    return db.query(models.SyncLog).filter(
        models.SyncLog.status == "RUNNING"
    ).first() is not None

def get_sync_logs(db: Session, limit: int = 50, user_id: any = None):
    return (
        db.query(models.SyncLog)
        .order_by(models.SyncLog.timestamp.desc())
        .limit(limit)
        .all()
    )

def create_sync_log(db: Session, log_or_user_id: any, log: schemas.SyncLogBase = None, user_id: any = None):
    actual_log = log if isinstance(log_or_user_id, int) else log_or_user_id
    db_log = models.SyncLog(**actual_log.model_dump())
    db.add(db_log)
    db.commit()
    db.refresh(db_log)
    return db_log

def fail_orphaned_running_logs(db: Session) -> int:
    orphans = db.query(models.SyncLog).filter(models.SyncLog.status == "RUNNING").all()
    for log in orphans:
        log.status = "FAILED"
        log.error_message = "Interrupted — the server restarted while this run was in progress."
    if orphans:
        db.commit()
    return len(orphans)

def update_scraper_log(db: Session, log_id: int, status: str = None, jobs_found: int = None, error_message: str = None, detailed_logs: str = None, raw_logs: str = None) -> models.SyncLog:
    log = db.query(models.SyncLog).filter(models.SyncLog.id == log_id).first()
    if log:
        if status:
            log.status = status
        if jobs_found is not None:
            log.jobs_found = jobs_found
        if error_message:
            log.error_message = error_message
        if detailed_logs is not None:
            log.detailed_logs = detailed_logs
        if raw_logs is not None:
            log.raw_logs = raw_logs
        db.commit()
        db.refresh(log)
    return log

def delete_old_sync_logs(db: Session, days: int = 14, user_id: any = None) -> int:
    cutoff_date = datetime.now(timezone.utc) - timedelta(days=days)
    old_logs = db.query(models.SyncLog).filter(
        models.SyncLog.timestamp < cutoff_date
    ).all()
    count = len(old_logs)
    if count > 0:
        for log in old_logs:
            db.delete(log)
        db.commit()
    return count

def delete_all_scraper_logs(db: Session, user_id: any = None) -> int:
    count = db.query(models.SyncLog).delete()
    db.commit()
    return count

ZERO_STREAK_ALERT_THRESHOLD = 3

def get_target_health(db: Session, run_limit: int = 20, user_id: any = None) -> list:
    logs = (
        db.query(models.SyncLog)
        .filter(models.SyncLog.detailed_logs.isnot(None))
        .order_by(models.SyncLog.timestamp.desc())
        .limit(run_limit)
        .all()
    )

    history = {}
    for log in logs:
        try:
            entries = json.loads(log.detailed_logs)
        except Exception:
            continue

        if not isinstance(entries, list):
            continue

        for entry in entries:
            company = entry.get("company")
            if not company:
                continue
            if entry.get("status") == "SKIPPED":
                continue
            history.setdefault(company, []).append({
                "timestamp": schemas.as_utc(log.timestamp),
                "status": entry.get("status"),
                "message": entry.get("message") or "",
                "jobs_found": entry.get("jobs_found") or 0,
            })

    results = []
    for company, runs in history.items():
        consecutive_failures = 0
        for run in runs:
            if run["status"] == "FAILED":
                consecutive_failures += 1
            else:
                break

        successes = sum(1 for r in runs if r["status"] == "SUCCESS")
        last_success_at = next((r["timestamp"] for r in runs if r["status"] == "SUCCESS"), None)

        zero_streak = 0
        for run in runs:
            if run["status"] == "SUCCESS" and run["jobs_found"] == 0:
                zero_streak += 1
            else:
                break

        positive_runs = [r["jobs_found"] for r in runs if r["status"] == "SUCCESS" and r["jobs_found"] > 0]
        historical_avg_jobs_found = (
            round(sum(positive_runs) / len(positive_runs), 1) if positive_runs else 0.0
        )

        possibly_silent_failure = (
            zero_streak >= ZERO_STREAK_ALERT_THRESHOLD and historical_avg_jobs_found >= 1
        )

        results.append({
            "company": company,
            "last_status": runs[0]["status"],
            "last_message": runs[0]["message"],
            "runs_seen": len(runs),
            "consecutive_failures": consecutive_failures,
            "success_rate": round(successes / len(runs), 2),
            "last_success_at": last_success_at,
            "zero_streak": zero_streak,
            "historical_avg_jobs_found": historical_avg_jobs_found,
            "possibly_silent_failure": possibly_silent_failure,
        })

    results.sort(key=lambda r: (-r["consecutive_failures"], not r["possibly_silent_failure"], r["success_rate"]))
    return results

def list_knowledge(db: Session, user_id: any = None):
    return db.query(models.Knowledge).order_by(models.Knowledge.created_at.desc()).all()

def add_knowledge(db: Session, *args, **kwargs):
    text = kwargs.get("text") or args[-1]
    doc_id = kwargs.get("doc_id") or args[-2]
    k = models.Knowledge(id=doc_id, text=text)
    db.add(k)
    db.commit()
    db.refresh(k)
    return k

def delete_knowledge(db: Session, *args, **kwargs):
    doc_id = kwargs.get("doc_id") or args[-1]
    db.query(models.Knowledge).filter(models.Knowledge.id == doc_id).delete()
    db.commit()

def get_knowledge_text(db: Session, user_id: any = None) -> str:
    chunks = list_knowledge(db)
    if not chunks:
        return ""
    return "\n\n".join([chunk.text for chunk in chunks])
