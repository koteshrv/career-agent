"""Shared helpers used across every scraper source: link filtering against
already-scraped jobs, dedup against the DB, and the target/keyword config
loaders. Candidate-link validation and job-sniffing heuristics
(is_valid_candidate / _extract_jobs_from_text — filtering raw scraped ATS
content) now live in backend/universal/providers/_generic-extract.mjs; there
is no Python HTTP/HTML-parsing path left here."""
import json
import logging
import re
from datetime import datetime, timedelta
from typing import List, Dict, Any, Optional

from sqlalchemy.orm import Session

from backend.database import models

logger = logging.getLogger(__name__)


def load_locations(db: Session = None, user_id: any = None) -> List[str]:
    # Default to empty (allow all) if no explicit location prefs
    default_locs = []
    if db is not None:
        settings = db.query(models.Settings).first()
        if settings and settings.location_prefs:
            try:
                prefs = json.loads(settings.location_prefs)
                inc = prefs.get("include", "")
                only = prefs.get("only", "")
                combined = []
                if inc:
                    combined.extend([x.strip().lower() for x in inc.split(",")])
                if only:
                    combined.extend([x.strip().lower() for x in only.split(",")])
                if combined:
                    return combined
            except Exception:
                pass
    return default_locs


DEFAULT_KEYWORDS = ["software", "engineer", "developer", "backend", "frontend", "python"]


def load_filter_rules(db: Session = None, user_id: any = None) -> Dict[str, List[str]]:
    """Loads Level 1 (title filter) rules: positive keywords and negative exclusions.
    Returns: {"positive": [...], "negative": [...]}
    """
    import re

    positive = set()
    negative = set()

    if db is not None:
        settings = db.query(models.Settings).first()
        if settings:
            # 1. Target roles (full titles and clean tokens)
            if settings.target_roles:
                try:
                    roles = json.loads(settings.target_roles)
                    stop_words = {"senior", "junior", "lead", "staff", "principal", "manager", "director", "head", "vp", "president", "architect"}
                    for role in roles:
                        if not isinstance(role, str):
                            continue
                        r = role.strip()
                        if r:
                            positive.add(r)
                            words = re.findall(r'\b[a-zA-Z]{2,}\b', r.lower())
                            for w in words:
                                if w not in stop_words:
                                    positive.add(w)
                except Exception:
                    pass

            # 2. Configured excludes (e.g. Salesforce, SAP, Android, iOS, Junior, etc.)
            if settings.excludes:
                try:
                    ex = json.loads(settings.excludes)
                    if isinstance(ex, list):
                        for e in ex:
                            if isinstance(e, str) and e.strip():
                                negative.add(e.strip().lower())
                except Exception:
                    pass

            # 3. Explicit search keywords from settings
            if settings.search_keywords:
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


def load_keywords(db: Session = None, user_id: any = None) -> List[str]:
    return load_filter_rules(db)["positive"]


def load_targets() -> List[Dict[str, Any]]:
    try:
        with open("providers.json", "r") as f:
            return json.load(f)
    except Exception as e:
        logger.error(f"Failed to load providers.json: {e}")
        return []


def has_been_notified(db: Session, user_id: any, url: str = None) -> bool:
    target_url = url if url is not None else user_id
    existing = db.query(models.Job).filter(
        models.Job.url == target_url
    ).first()
    if existing and existing.status in ["REJECTED", "TRASH", "IGNORED"]:
        return False
    return existing is not None


def record_job(
    db: Session,
    *args,
    **kwargs
) -> models.Job:
    """Accepts either record_job(db, company, title, url, ...) or legacy record_job(db, user_id, company, title, url, ...)."""
    pos_args = list(args)
    if pos_args and isinstance(pos_args[0], int):
        pos_args.pop(0)

    company = kwargs.get("company") or (pos_args.pop(0) if pos_args else "")
    title = kwargs.get("title") or (pos_args.pop(0) if pos_args else "")
    url = kwargs.get("url") or (pos_args.pop(0) if pos_args else "")
    location = kwargs.get("location") or (pos_args.pop(0) if pos_args else "")
    description = kwargs.get("description") or (pos_args.pop(0) if pos_args else None)
    fingerprint = kwargs.get("fingerprint") or (pos_args.pop(0) if pos_args else None)
    ats_provider = kwargs.get("ats_provider")

    existing = db.query(models.Job).filter(models.Job.url == url).first()
    if existing:
        if description and not existing.description:
            existing.description = description
        if fingerprint and not existing.fingerprint:
            existing.fingerprint = fingerprint
        if ats_provider and not existing.ats_provider:
            existing.ats_provider = ats_provider
        if existing.status in ["REJECTED", "TRASH", "IGNORED"]:
            existing.status = "NEW"
            existing.match_score = None
            existing.match_reason = None
        return existing
    job = models.Job(
        company=company,
        title=title,
        url=url,
        location=location,
        description=description,
        fingerprint=fingerprint,
        ats_provider=ats_provider,
        country_code=_country_code_for(location, db),
    )
    db.add(job)
    return job


def _country_code_for(location: str, db) -> Optional[str]:
    """ISO country for a scraped location string, or None when unresolvable.

    Stored at insert time so country filters have something to group by; the
    gazetteer is only consulted here, never on the read path.
    """
    if not location:
        return None
    try:
        from backend.services import geo_service
        return geo_service.resolve_location_string(location, db.get_bind()).country_code
    except Exception:  # an unseeded or missing gazetteer must not block a scrape
        return None


_PREFIXES = ("word:", "stem:")  # same opt-in prefixes as sources/title-keywords.mjs


def exclude_label(term: str) -> str:
    """An exclude as the user typed it, minus any word:/stem: prefix (for match_reason)."""
    t = (term or "").strip()
    return t.split(":", 1)[1].strip() if t.lower().startswith(_PREFIXES) else t


def exclude_matches(term: str, text: str) -> bool:
    r"""Whole-word/phrase, case-insensitive match of one exclude: "intern" hits
    "Engineering Intern" but not "International", "Internal" or "Internet".
    Lookarounds rather than \b so "c++" / ".net" anchor correctly. `stem:x`
    keeps the left boundary only (x and anything it starts)."""
    t = (term or "").strip().lower()
    stem = t.startswith("stem:")
    t = exclude_label(t)
    if not t or not text:
        return False
    body = r"\s+".join(re.escape(w) for w in t.split())
    return re.search(rf"(?<!\w){body}" + ("" if stem else r"(?!\w)"), text, re.IGNORECASE) is not None


def node_excludes(terms: List[str]) -> List[str]:
    """User excludes as sources/title-keywords.mjs entries: `word:`-prefixed so the
    Node title/content filters use the same whole-word rule as exclude_matches."""
    out = []
    for t in terms or []:
        t = (t or "").strip()
        if t:
            out.append(t if t.lower().startswith(_PREFIXES) else f"word:{t}")
    return out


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
        if exclude_matches(neg, title_lower):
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
    if not description or not excludes:
        return True, None
    for ex in excludes:
        if ex and exclude_matches(ex, description):
            return False, exclude_label(ex)
    return True, None


# First-sync scope when the user has not picked companies yet: a small, diverse
# set of India GCCs and product companies (IT-services captives deliberately
# left out), instead of the first N rows of providers.json.
DEFAULT_SYNC_COMPANIES = (
    # Global product companies / GCCs with large India engineering centres
    "Google", "Microsoft", "Amazon", "Atlassian", "Walmart Global Tech", "Nvidia", "Intuit",
    "Adobe", "Salesforce", "Uber", "Cisco", "PayPal", "Goldman Sachs", "JP Morgan Chase",
    "Morgan Stanley", "Qualcomm", "Databricks", "Snowflake", "Stripe", "Airbnb", "Zscaler",
    "Cloudflare", "ServiceNow", "Mastercard", "Micron Technology",
    # Indian product companies
    "Flipkart", "Swiggy", "Razorpay", "PhonePe", "Meesho", "CRED", "Groww", "Freshworks",
    "Postman", "BrowserStack", "Zepto", "Paytm", "MakeMyTrip", "Juspay", "Sarvam AI",
)
FIRST_SYNC_LIMIT = 60
# Domain words too generic to say anything about a role ("Engineering Manager").
_GENERIC_DOMAIN_WORDS = {"engineering", "tech", "services", "infra", "tools"}


def default_sync_companies(db: Session, targets: List[Dict[str, Any]]) -> List[str]:
    """Up to FIRST_SYNC_LIMIT companies for a sync with no explicit selection.

    With saved location prefs / target roles: companies whose providers.json
    entry mentions a preferred location (notes, sfLocation, URLs...) or whose
    `domain` words appear in the target roles, curated defaults first, then
    topped up with the curated defaults. Without prefs: the curated defaults.
    """
    # ponytail: substring heuristic over providers.json fields; add a real
    # per-company location field to providers.json if this picks badly.
    known = [t.get("company") for t in targets if t.get("company")]
    curated = [c for c in DEFAULT_SYNC_COMPANIES if c in set(known)]
    locs = [l for l in load_locations(db) if l]
    roles = ""
    settings = db.query(models.Settings).first() if db is not None else None
    if settings and settings.target_roles:
        try:
            roles = " ".join(r for r in json.loads(settings.target_roles) if isinstance(r, str)).lower()
        except ValueError:
            pass
    if not locs and not roles:
        return curated[:FIRST_SYNC_LIMIT]

    def fits(t: Dict[str, Any]) -> bool:
        hay = json.dumps({k: v for k, v in t.items() if k != "company"}).lower()
        words = set((t.get("domain") or "").replace("-", " ").split()) - _GENERIC_DOMAIN_WORDS
        return any(l in hay for l in locs) or any(w in roles for w in words)

    fit = {t["company"] for t in targets if t.get("company") and fits(t)}
    ordered = [c for c in curated if c in fit] + [c for c in known if c in fit] + curated
    return list(dict.fromkeys(ordered))[:FIRST_SYNC_LIMIT]


def effective_active_companies(db: Session, targets: List[Dict[str, Any]] = None) -> List[str]:
    """The companies a normal sync will actually walk: the user's explicit
    selection, nothing for an explicit "none", else default_sync_companies."""
    active = get_active_companies(db)
    if active == ["__NONE__"]:
        return []
    if active:
        return active
    return default_sync_companies(db, targets if targets is not None else load_targets())


def get_active_companies(db: Session, user_id: any = None) -> List[str]:
    """The raw stored selection: a list of companies, [] when the user never chose
    (a sync then uses default_sync_companies), or ['__NONE__'] for "none"."""
    settings = db.query(models.Settings).first()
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
    and entity decoder the job-listing providers use, with native SimHash
    fingerprint and liveness classification. There is no separate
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


def commit_jobs(db: Session, user_id_or_jobs: any = None, jobs: list = None) -> bool:
    """Persist collected jobs. Accepts commit_jobs(db, jobs) or legacy commit_jobs(db, user_id, jobs)."""
    if isinstance(user_id_or_jobs, list):
        job_list = user_id_or_jobs
    else:
        job_list = jobs or []

    if not job_list:
        return True
    unique_jobs = {}
    for job in job_list:
        unique_jobs[job["url"]] = job

    for url, job in unique_jobs.items():
        logger.debug(f"  Committing: [{job.get('company')}] {job.get('title', '(no title)')} -> {url[:80]}")
        record_job(
            db,
            job["company"],
            job["title"],
            url,
            job.get("location", ""),
            job.get("description"),
            job.get("fingerprint"),
            ats_provider=job.get("ats_provider"),
        )

    try:
        db.commit()
        logger.info(f"Successfully committed {len(unique_jobs)} new jobs to the database.")
        return True
    except Exception as e:
        db.rollback()
        logger.error(f"Failed to commit jobs: {e}")
        return False
