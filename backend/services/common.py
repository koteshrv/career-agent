"""Shared helpers used across every scraper source: link filtering against
already-scraped jobs, dedup against the DB, and the target/keyword config
loaders. Candidate-link validation and job-sniffing heuristics
(is_valid_candidate / _extract_jobs_from_text — filtering raw scraped ATS
content) now live in backend/universal/providers/_generic-extract.mjs; there
is no Python HTTP/HTML-parsing path left here."""
import json
import logging
from datetime import datetime, timedelta
from typing import List, Dict, Any

from sqlalchemy.orm import Session

from backend.database import models

logger = logging.getLogger(__name__)


def load_locations(db: Session, user_id: int) -> List[str]:
    # Default to empty (allow all) if no explicit location prefs
    default_locs = []
    if db is not None:
        from backend.database import models
        user = db.query(models.User).filter(models.User.id == user_id).first()
        if user and user.location_prefs:
            try:
                import json
                prefs = json.loads(user.location_prefs)
                inc = prefs.get("include", "")
                only = prefs.get("only", "")
                # We can construct a list of allowed locs
                combined = []
                if inc: combined.extend([x.strip().lower() for x in inc.split(",")])
                if only: combined.extend([x.strip().lower() for x in only.split(",")])
                if combined:
                    return combined
            except Exception:
                pass
    return default_locs


DEFAULT_KEYWORDS = ["software", "engineer", "developer", "backend", "frontend", "python"]

def load_filter_rules(db: Session, user_id: int) -> Dict[str, List[str]]:
    """Loads Level 1 (title filter) rules: positive keywords and negative exclusions.
    Returns: {"positive": [...], "negative": [...]}
    """
    import json
    import re

    positive = set()
    negative = set()

    if db is not None:
        user = db.query(models.User).filter(models.User.id == user_id).first()
        if user:
            # 1. User target roles (full titles and clean tokens)
            if user.target_roles:
                try:
                    roles = json.loads(user.target_roles)
                    stop_words = {"senior", "junior", "lead", "staff", "principal", "manager", "director", "head", "vp", "president", "architect"}
                    for role in roles:
                        if not isinstance(role, str): continue
                        r = role.strip()
                        if r:
                            positive.add(r)
                            words = re.findall(r'\b[a-zA-Z]{2,}\b', r.lower())
                            for w in words:
                                if w not in stop_words:
                                    positive.add(w)
                except Exception:
                    pass

            # 2. User configured excludes (e.g. Salesforce, SAP, Android, iOS, Junior, etc.)
            if user.excludes:
                try:
                    ex = json.loads(user.excludes)
                    if isinstance(ex, list):
                        for e in ex:
                            if isinstance(e, str) and e.strip():
                                negative.add(e.strip().lower())
                except Exception:
                    pass

        # 3. Explicit search keywords from settings
        settings = db.query(models.Settings).filter(models.Settings.user_id == user_id).first()
        if settings and settings.search_keywords:
            try:
                parsed = json.loads(settings.search_keywords)
                if isinstance(parsed, list):
                    for k in parsed:
                        if isinstance(k, str) and k.strip():
                            positive.add(k.strip())
            except Exception:
                pass

    if not positive:
        positive.update(DEFAULT_KEYWORDS)

    return {
        "positive": list(positive),
        "negative": list(negative),
    }

def load_keywords(db: Session, user_id: int) -> List[str]:
    return load_filter_rules(db, user_id)["positive"]

def load_targets() -> List[Dict[str, Any]]:
    try:
        with open("providers.json", "r") as f:
            return json.load(f)
    except Exception as e:
        logger.error(f"Failed to load providers.json: {e}")
        return []

def has_been_notified(db: Session, user_id: int, url: str) -> bool:
    seven_days_ago = datetime.now() - timedelta(days=7)
    existing = db.query(models.Job).filter(
        models.Job.user_id == user_id, models.Job.url == url, models.Job.created_at > seven_days_ago
    ).first()
    if existing and existing.status in ["REJECTED", "TRASH", "IGNORED"]:
        return False
    return existing is not None

def record_job(
    db: Session,
    user_id: int,
    company: str,
    title: str,
    url: str,
    location: str = "",
    description: str = None,
    fingerprint: str = None
) -> models.Job:
    existing = db.query(models.Job).filter(models.Job.user_id == user_id, models.Job.url == url).first()
    if existing:
        if description and not existing.description:
            existing.description = description
        if fingerprint and not existing.fingerprint:
            existing.fingerprint = fingerprint
        if existing.status in ["REJECTED", "TRASH", "IGNORED"]:
            existing.status = "NEW"
            existing.match_score = None
            existing.match_reason = None
        return existing
    job = models.Job(
        user_id=user_id,
        company=company,
        title=title,
        url=url,
        location=location,
        description=description,
        fingerprint=fingerprint
    )
    db.add(job)
    return job

def check_keywords_and_location(
    title: str,
    location: str,
    keywords: List[str],
    locations: List[str],
    negative_keywords: List[str] = None
) -> bool:
    import re
    title_lower = title.lower() if title else ""
    loc_lower = location.lower() if location else ""

    # 1. Negative exclusions (user-configured excludes)
    negatives = negative_keywords if negative_keywords is not None else []
    for neg in negatives:
        if not neg:
            continue
        neg_clean = neg.strip().lower()
        if not neg_clean:
            continue
        # For short tokens (<= 3 chars, e.g. "sap", "ios", "php"), match on word boundaries
        if len(neg_clean) <= 3 and neg_clean.isalnum():
            if re.search(rf"\b{re.escape(neg_clean)}\b", title_lower):
                return False
        else:
            if neg_clean in title_lower:
                return False

    # 2. Positive role match (if user specified target roles/keywords)
    if keywords:
        matched = False
        for kw in keywords:
            if not kw:
                continue
            kw_clean = kw.strip().lower()
            if not kw_clean:
                continue
            # Match acronyms (<= 3 chars, e.g. "sde", "swe", "mts", "ai", "ml") with word boundaries
            if len(kw_clean) <= 3 and kw_clean.isalnum():
                if re.search(rf"\b{re.escape(kw_clean)}\b", title_lower):
                    matched = True
                    break
            else:
                if kw_clean in title_lower:
                    matched = True
                    break
        if not matched:
            return False

    # We NO LONGER require a strict substring match on keywords (e.g. "software").
    # If the title is "SDE", a strict keyword match fails. We let Gemini evaluate it.

    # 3. Location match via GeoNames resolver
    if not locations or not location:
        return True

    try:
        from backend.services.geo_service import match_job_location
        return match_job_location(location, locations)
    except Exception as e:
        logger.debug(f"Geo matching fallback: {e}")
        return any(l in loc_lower for l in locations)

def check_jd_content(description: str, excludes: List[str]) -> tuple[bool, str | None]:
    """Evaluates Level 2 zero-token content filter on a job description.
    Returns (True, None) if clean, or (False, matched_dealbreaker) if an excluded stack/keyword is found.
    """
    import re
    if not description or not excludes:
        return True, None
    desc_lower = description.lower()
    for ex in excludes:
        if not ex:
            continue
        term = ex.strip().lower()
        if not term:
            continue
        # Short terms (<= 3 chars, e.g. "php", "sap", "ios") match on word boundaries
        if len(term) <= 3 and term.isalnum():
            if re.search(rf"\b{re.escape(term)}\b", desc_lower):
                return False, ex
        else:
            if term in desc_lower:
                return False, ex
    return True, None

def get_active_companies(db: Session, user_id: int) -> List[str]:
    """Return the list of companies the user enabled in Settings, or [] for 'all'. Returns ['__NONE__'] if explicitly 0."""
    settings = db.query(models.Settings).filter(models.Settings.user_id == user_id).first()
    if not settings or not settings.active_companies:
        return []
    try:
        active = json.loads(settings.active_companies)
        return active if isinstance(active, list) else []
    except Exception:
        return []
async def process_jobs(items: Dict[str, str], content_filter: dict = None) -> Dict[str, dict]:
    """Fetch (for a URL mapped to `None`/empty) or reuse (for a URL already
    mapped to known text) job posting content, and return `{text, fingerprint,
    liveness, content_passed}` per URL.

    Delegates entirely to sources/process-jobs.mjs: fetching reuses
    the same hardened HTTP layer (_http.mjs: timeout, retry, redirect:'error')
    and entity decoder the job-listing providers use, and the SimHash
    fingerprint / liveness classification are career-ops's own
    fingerprint-core.mjs / liveness-core.mjs designs. There is no separate
    Python HTTP/HTML-parsing or content-processing path.
    """
    import asyncio
    from pathlib import Path

    empty = {"text": "", "fingerprint": "", "liveness": "expired", "content_passed": False}
    results = {url: empty for url in items}
    if not items:
        return results

    payload = {"items": items}
    if content_filter:
        payload["content_filter"] = content_filter

    script = Path(__file__).resolve().parents[2] / "sources" / "process-jobs.mjs"
    proc = await asyncio.create_subprocess_exec(
        "node", str(script), json.dumps(payload),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await proc.communicate()
    if proc.returncode != 0:
        logger.error(f"process-jobs.mjs failed: {stderr.decode(errors='ignore')}")
        return results

    try:
        results.update(json.loads(stdout.decode()))
    except Exception as e:
        logger.error(f"process-jobs.mjs returned unparseable output: {e}")
    return results


def commit_jobs(db: Session, user_id: int, jobs: list) -> bool:
    """Persist collected jobs. Returns False if the commit failed — jobs were NOT saved.

    Previously this swallowed the exception with only a log line, so a DB write failure
    (locked file, disk full) looked identical to success everywhere downstream: the caller
    still counted those jobs as "found" even though nothing was persisted.
    """
    if not jobs:
        return True
    unique_jobs = {}
    for job in jobs:
        unique_jobs[job["url"]] = job

    for url, job in unique_jobs.items():
        logger.debug(f"  Committing: [{job.get('company')}] {job.get('title', '(no title)')} -> {url[:80]}")
        record_job(
            db,
            user_id,
            job["company"],
            job["title"],
            url,
            job.get("location", ""),
            job.get("description"),
            job.get("fingerprint")
        )

    try:
        db.commit()
        logger.info(f"Successfully committed {len(unique_jobs)} new jobs to the database.")
        return True
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to commit jobs: {e}")
        return False


def load_scan_depth(db: Session, user_id: int) -> int:
    default_depth = 500
    if db is not None:
        from backend.database import models
        user = db.query(models.User).filter(models.User.id == user_id).first()
        if user and user.location_prefs:
            try:
                import json
                prefs = json.loads(user.location_prefs)
                depth = prefs.get("scanDepth")
                if depth and isinstance(depth, int) and depth > 0:
                    return depth
            except Exception:
                pass
    return default_depth

