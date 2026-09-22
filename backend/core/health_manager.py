import logging
from sqlalchemy.orm import Session
from datetime import datetime, timezone, timedelta
from backend.database.models import ScraperHealth
from backend.services.notifications import send_telegram_message, escape_md

logger = logging.getLogger(__name__)


def update_health(db: Session, company_logs_or_user_id: any, company_logs: list = None):
    """
    Parses the company_logs from a scraper run and updates the scraper_health table.
    Sends Telegram notifications if a provider transitions to BLOCKED or BROKEN.
    Accepts update_health(db, company_logs) or legacy update_health(db, user_id, company_logs).
    """
    if isinstance(company_logs_or_user_id, list):
        logs = company_logs_or_user_id
    else:
        logs = company_logs or []

    for log in logs:
        company = log.get("company")
        if not company or company == "Database commit":
            continue

        status = log.get("status")
        message = log.get("message", "")

        if status == "SKIPPED":
            continue

        health = db.query(ScraperHealth).filter(
            ScraperHealth.provider_name == company
        ).first()
        if not health:
            health = ScraperHealth(provider_name=company, status="OPERATIONAL", consecutive_failures=0)
            db.add(health)

        previous_status = health.status
        health.last_run_at = datetime.now(timezone.utc)
        
        if status == "SUCCESS":
            health.status = "OPERATIONAL"
            health.last_success_at = datetime.now(timezone.utc)
            health.consecutive_failures = 0
            health.error_message = None
        else:
            msg_lower = message.lower() if message else ""
            if "timeout" in msg_lower or "403" in msg_lower or "captcha" in msg_lower or "cloudflare" in msg_lower or "access denied" in msg_lower:
                health.status = "BLOCKED"
            else:
                health.status = "BROKEN"
                
            health.consecutive_failures = (health.consecutive_failures or 0) + 1
            health.error_message = message
            
            if previous_status == "OPERATIONAL" or health.consecutive_failures % 5 == 0:
                alert_msg = (
                    f"🚨 *CareerAgent Alert* 🚨\n\n"
                    f"ATS Provider *{escape_md(company)}* is currently `{health.status}`.\n\n"
                    f"*Error:* {escape_md(message)}\n"
                    f"*Consecutive Failures:* {health.consecutive_failures}"
                )
                send_telegram_message(db, alert_msg)
                    
    try:
        db.commit()
    except Exception as e:
        logger.error(f"Failed to commit health updates: {e}")
        db.rollback()


def is_provider_blocked(db: Session, provider_name_or_user_id: any, provider_name: str = None) -> bool:
    """
    Checks if a provider is in a BLOCKED state and needs a 24-hour cooldown.
    Accepts is_provider_blocked(db, provider_name) or legacy is_provider_blocked(db, user_id, provider_name).
    """
    if provider_name is not None:
        target_name = provider_name
    else:
        target_name = str(provider_name_or_user_id)

    health = db.query(ScraperHealth).filter(
        ScraperHealth.provider_name == target_name
    ).first()
    if not health:
        return False
        
    if health.status == "BLOCKED" and health.last_run_at:
        now = datetime.now(timezone.utc)
        last_run = health.last_run_at
        if last_run.tzinfo is None:
            last_run = last_run.replace(tzinfo=timezone.utc)
             
        if now - last_run < timedelta(hours=24):
            return True
            
    return False
