import logging
import json
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from backend.database.database import SessionLocal
from backend.database import crud
from backend.database import schemas
from backend.services import notifications
from backend.services import crowdsourcing
from backend.database import models
from backend.services.api_engine import run_api_sync, evaluate_new_jobs

logger = logging.getLogger(__name__)

scheduler = BackgroundScheduler()
CROWDSOURCE_INTERVAL_MINUTES = 10
ADMIN_USER_ID = 1


class RunLogCaptureHandler(logging.Handler):
    def __init__(self):
        super().__init__()
        self.logs = []
        self.formatter = logging.Formatter('%(asctime)s - %(levelname)s - %(name)s - %(message)s')

    def emit(self, record):
        try:
            self.logs.append(self.format(record))
        except Exception:
            pass


def _scheduled_sync(user_id: any = None):
    """Run the scheduled scraper from a self-managed DB session (no request context)."""
    db = SessionLocal()

    if crud.has_running_sync(db):
        logger.warning("Skipping scheduled scrape — a scrape is already RUNNING.")
        db.close()
        return

    log = crud.create_sync_log(db, schemas.SyncLogBase(jobs_found=0, status="RUNNING", trigger_source="CRON"))

    capture_handler = RunLogCaptureHandler()
    capture_handler.setLevel(logging.INFO)
    logging.getLogger().addHandler(capture_handler)

    try:
        settings = crud.get_settings(db)
        if settings and settings.trash_retention_days and settings.trash_retention_days > 0:
            deleted_trash = crud.clean_old_trash(db, settings.trash_retention_days)
            if deleted_trash > 0:
                logger.info(f"Cleaned up {deleted_trash} old trash items.")

        deleted_logs = crud.delete_old_sync_logs(db, 14)
        if deleted_logs > 0:
            logger.info(f"Cleaned up {deleted_logs} old scraper logs.")

        new_jobs, company_logs = run_api_sync(db)

        logger.info(f"Scheduled scrape complete. Found {len(new_jobs)} new jobs.")
        raw_logs_str = "\n".join(capture_handler.logs)
        crud.update_scraper_log(db, log.id, jobs_found=len(new_jobs), status="SUCCESS", detailed_logs=json.dumps(company_logs), raw_logs=raw_logs_str)
        notifications.notify_broken_targets(db)
        notifications.ping_healthcheck(db, True)
        evaluate_new_jobs(db, new_jobs)
    except Exception as e:
        raw_logs_str = "\n".join(capture_handler.logs)
        crud.update_scraper_log(db, log.id, status="FAILED", error_message=str(e), raw_logs=raw_logs_str)
        logger.error(f"Scheduled scrape failed: {e}")
        notifications.notify_sync_run_failed(db, str(e), "CRON")
        notifications.ping_healthcheck(db, False)
    finally:
        logging.getLogger().removeHandler(capture_handler)
        db.close()


def _scheduled_crowdsource_push(user_id: any = None):
    db = SessionLocal()
    try:
        result = crowdsourcing.push_jobs(db)
        if not result.get("success") and not result.get("skipped"):
            logger.warning(f"[Crowdsource] Scheduled push failed: {result.get('reason')}")
    except Exception as e:
        logger.error(f"[Crowdsource] Scheduled push crashed: {e}")
    finally:
        db.close()


def reschedule(cron_expr: str, user_id: any = None) -> bool:
    if not cron_expr:
        return False
    try:
        trigger = CronTrigger.from_crontab(cron_expr)
    except Exception as e:
        logger.error(f"Invalid cron expression '{cron_expr}': {e}")
        return False
    scheduler.add_job(_scheduled_sync, trigger, id="scheduled_sync", name="scheduled_sync", replace_existing=True)
    logger.info(f"Scheduled scraper with cron '{cron_expr}'.")
    return True


def activate_user(user_id: any = None, cron_expr: str = "0 */12 * * *") -> None:
    reschedule(cron_expr)
    scheduler.add_job(
        _scheduled_crowdsource_push,
        IntervalTrigger(minutes=CROWDSOURCE_INTERVAL_MINUTES),
        id="crowdsource_push",
        name="crowdsource_push",
        replace_existing=True,
    )


def start():
    """Start the scheduler and install jobs."""
    if not scheduler.running:
        scheduler.start()
    db = SessionLocal()
    try:
        settings = crud.get_settings(db)
        cron_expr = settings.cron_schedule if settings and settings.cron_schedule else "0 */12 * * *"
        reschedule(cron_expr)
        scheduler.add_job(
            _scheduled_crowdsource_push,
            IntervalTrigger(minutes=CROWDSOURCE_INTERVAL_MINUTES),
            id="crowdsource_push",
            name="crowdsource_push",
            replace_existing=True,
        )
        logger.info(f"Scheduled scrape + crowdsource push (crowdsourcing every {CROWDSOURCE_INTERVAL_MINUTES} min).")
    except Exception as e:
        logger.error(f"Failed to configure scheduler jobs: {e}")
    finally:
        db.close()
