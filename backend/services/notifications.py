"""Telegram push alerts + healthchecks.io dead-man's-switch ping for scrape-run outcomes.

Settings already has telegram_bot_token/telegram_chat_id (encrypted at rest) and a
telegram_alerts_enabled toggle, but nothing previously called the Telegram Bot API —
this module is that missing piece.

A notification failure must never break the scrape run it's reporting on, so every
public function here catches its own exceptions and returns/logs rather than raising.
"""
import logging
from datetime import datetime, timezone

import requests
from sqlalchemy.orm import Session

from backend.database import crud, models

logger = logging.getLogger(__name__)

TELEGRAM_API_URL = "https://api.telegram.org/bot{token}/sendMessage"

# Telegram's legacy Markdown parser rejects the whole message (HTTP 400 "can't parse
# entities") on an unbalanced _ * ` or [. Scraper errors routinely contain all of these —
# selectors, file paths, config keys like no_results_text — so any interpolated dynamic
# value MUST go through escape_md(), or the alert silently never arrives.
_MARKDOWN_SPECIALS = ("_", "*", "`", "[")


def escape_md(text: str) -> str:
    """Escape Telegram legacy-Markdown control characters in dynamic content."""
    if not text:
        return ""
    for ch in _MARKDOWN_SPECIALS:
        text = text.replace(ch, "\\" + ch)
    return text

# How many consecutive FAILED runs a target needs before we alert on it. Kept as a code
# constant rather than a Settings column since there's nothing for the user to tune here.
TARGET_FAILURE_ALERT_THRESHOLD = 3


def send_telegram_message(db: Session, text_or_user_id: any = None, text: str = None) -> bool:
    """Send a message via the configured Telegram bot.
    Accepts send_telegram_message(db, text) or legacy send_telegram_message(db, user_id, text).
    Returns False (not an exception) if alerts are disabled, unconfigured, or the send fails."""
    actual_text = text if text is not None else str(text_or_user_id)
    try:
        settings = crud.get_settings(db)
    except Exception as e:
        logger.error(f"[Telegram] Failed to load settings: {e}")
        return False

    if not settings or not settings.telegram_alerts_enabled:
        return False

    token = settings.telegram_bot_token
    chat_id = settings.telegram_chat_id
    if not token or not chat_id:
        return False

    url = TELEGRAM_API_URL.format(token=token)
    try:
        resp = requests.post(
            url,
            json={"chat_id": chat_id, "text": actual_text, "parse_mode": "Markdown"},
            timeout=10,
        )
        if resp.status_code == 200:
            return True

        # A 400 here is almost always a Markdown parse failure on interpolated content.
        # Delivering the alert as plain text beats dropping it, so retry unformatted.
        if resp.status_code == 400:
            logger.warning(f"[Telegram] Markdown rejected ({resp.text[:200]}); retrying as plain text.")
            retry = requests.post(url, json={"chat_id": chat_id, "text": actual_text}, timeout=10)
            if retry.status_code == 200:
                return True
            logger.warning(f"[Telegram] Plain-text retry failed ({retry.status_code}): {retry.text[:200]}")
            return False

        logger.warning(f"[Telegram] Send failed ({resp.status_code}): {resp.text[:200]}")
        return False
    except Exception as e:
        logger.warning(f"[Telegram] Send failed: {e}")
        return False


def send_test_message(db: Session) -> str:
    """Send "CareerAgent test message" with the saved token/chat id, ignoring the
    alerts toggle. Returns None on success, else a reason safe to show the user
    (never the token-bearing URL)."""
    settings = crud.get_settings(db)
    if not settings.telegram_bot_token or not settings.telegram_chat_id:
        return "Save a Telegram bot token and chat id first."
    try:
        resp = requests.post(
            TELEGRAM_API_URL.format(token=settings.telegram_bot_token),
            json={"chat_id": settings.telegram_chat_id, "text": "CareerAgent test message"},
            timeout=10,
        )
    except requests.RequestException as e:
        return f"Could not reach Telegram ({type(e).__name__})."
    if resp.status_code == 200:
        return None
    try:
        detail = resp.json().get("description")
    except Exception:
        detail = None
    return f"Telegram rejected the message: {detail or f'HTTP {resp.status_code}'}"


MATCH_ALERT_MAX_LINES = 15


def notify_matches(db: Session, job_ids: list) -> int:
    """Send ONE Telegram message listing the jobs from an evaluation run that scored
    >= Settings.alert_min_score and were never alerted before, then stamp their
    alerted_at. Returns how many jobs were alerted (0 if none, or not delivered)."""
    if not job_ids:
        return 0
    try:
        settings = crud.get_settings(db)
        threshold = settings.alert_min_score if settings.alert_min_score is not None else 75
        jobs = (
            db.query(models.Job)
            .filter(
                models.Job.id.in_(job_ids),
                models.Job.match_score >= threshold,
                models.Job.alerted_at.is_(None),
            )
            .order_by(models.Job.match_score.desc())
            .all()
        )
        if not jobs:
            return 0
        lines = [
            f"• *{escape_md(j.company)}* — {escape_md(j.title)} ({j.match_score})\n  {escape_md(j.url)}"
            for j in jobs[:MATCH_ALERT_MAX_LINES]
        ]
        if len(jobs) > MATCH_ALERT_MAX_LINES:
            lines.append(f"+{len(jobs) - MATCH_ALERT_MAX_LINES} more")
        text = f"🎯 *CareerAgent — {len(jobs)} new match(es) ≥ {threshold}*\n\n" + "\n".join(lines)
        if not send_telegram_message(db, text):
            return 0
        now = datetime.now(timezone.utc)
        for j in jobs:
            j.alerted_at = now
        db.commit()
        return len(jobs)
    except Exception as e:
        logger.error(f"[Telegram] Match alert failed: {e}")
        return 0


def notify_sync_run_failed(db: Session, *args, **kwargs) -> None:
    """Alert on a full scrape-run crash.
    Accepts notify_sync_run_failed(db, error_message, trigger_source="MANUAL")
    or legacy notify_sync_run_failed(db, user_id, error_message, trigger_source="MANUAL").
    """
    pos_args = list(args)
    if pos_args and isinstance(pos_args[0], int) and not isinstance(pos_args[0], bool):
        pos_args.pop(0)

    err = kwargs.get("error_message") or (pos_args.pop(0) if pos_args else "")
    trig = kwargs.get("trigger_source") or (pos_args.pop(0) if pos_args else "MANUAL")

    text = (
        f"🚨 *CareerAgent — Scrape Run Failed* ({escape_md(str(trig))})\n\n"
        f"`{escape_md(str(err)[:500])}`"
    )
    send_telegram_message(db, text)


def notify_broken_targets(db: Session, user_id: any = None) -> None:
    """Alert once per break-streak when a target either:
      - crosses TARGET_FAILURE_ALERT_THRESHOLD consecutive explicit failures, or
      - crosses ZERO_STREAK_ALERT_THRESHOLD consecutive SUCCESS-but-0-jobs runs after a
        healthy history (crud.get_target_health's possibly_silent_failure signal).
    """
    try:
        health = crud.get_target_health(db, run_limit=20)
    except Exception as e:
        logger.error(f"[Telegram] Failed to compute target health for alerting: {e}")
        return

    failed = [h for h in health if h["consecutive_failures"] == TARGET_FAILURE_ALERT_THRESHOLD]
    silently_broken = [
        h for h in health
        if h["possibly_silent_failure"] and h["zero_streak"] == crud.ZERO_STREAK_ALERT_THRESHOLD
    ]
    if not failed and not silently_broken:
        return

    lines = [
        f"• *{escape_md(h['company'])}*: {h['consecutive_failures']} runs failed in a row"
        + (f"\n  _{escape_md(h['last_message'][:150])}_" if h.get("last_message") else "")
        for h in failed
    ]
    lines += [
        f"• *{escape_md(h['company'])}*: {h['zero_streak']} runs in a row found 0 jobs "
        f"(normally averages {h['historical_avg_jobs_found']}) — likely a broken selector, not a real dry spell"
        for h in silently_broken
    ]
    text = "⚠️ *CareerAgent — Target Health Alert*\n\n" + "\n".join(lines)
    send_telegram_message(db, text)


def ping_healthcheck(db: Session, *args, **kwargs) -> None:
    """Ping a healthchecks.io-compatible dead-man's-switch after a *scheduled* scrape run.
    Accepts ping_healthcheck(db, success=True) or legacy ping_healthcheck(db, user_id, success).
    """
    pos_args = list(args)
    if len(pos_args) >= 2 and isinstance(pos_args[0], int) and not isinstance(pos_args[0], bool):
        pos_args.pop(0)

    if pos_args:
        actual_success = bool(pos_args[0])
    else:
        actual_success = bool(kwargs.get("success", True))

    try:
        settings = crud.get_settings(db)
        ping_url = settings.healthcheck_ping_url if settings else None
    except Exception as e:
        logger.error(f"[Healthcheck] Failed to load settings: {e}")
        return
    if not ping_url:
        return
    url = ping_url if actual_success else f"{ping_url.rstrip('/')}/fail"
    try:
        requests.get(url, timeout=10)
    except Exception as e:
        logger.warning(f"[Healthcheck] Ping failed: {e}")
