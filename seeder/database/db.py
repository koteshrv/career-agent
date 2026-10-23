"""
database/db.py — Lightweight SQLite persistence for career-agent-seeder
"""

import hashlib
import json
import logging
import os
import re
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from collections import Counter, defaultdict
from typing import Dict, Iterable, List, Optional, Set, Tuple

from sqlalchemy import Column, Integer, LargeBinary, String, Text, DateTime, create_engine, event, or_
from sqlalchemy.orm import declarative_base, sessionmaker

try:
    from .geo import classify_location, company_presence, infer_country, jd_tier, normalize_location, remote_region
except ImportError:
    from database.geo import classify_location, company_presence, infer_country, jd_tier, normalize_location, remote_region
from extractor import rules_extract
from fetcher.jd_quality import assess
from fetcher.jd_markdown import apply_format_hints, repair

Base = declarative_base()

# A row whose fetch failed this many times becomes status 'failed' (counted as
# stored, so discovery stops retrying it until it is requeued).
MAX_FETCH_ATTEMPTS = 5

# Failures that come back the same on every refetch (a 401/403 or bot wall, or a
# page that answers 200 with the same non-JD every time) get one confirming retry
# on a later run instead of five. final_seeder.db: 3,056 Kotak metadata_only,
# 863 Tech Mahindra listing_page, 634 Persistent placeholder, 229 Cars24
# apply_form rows, each re-fetched (HTTP + browser render) up to five times.
MAX_PERMANENT_FETCH_ATTEMPTS = 2
_PERMANENT_BAD = {"placeholder", "metadata_only", "apply_form", "listing_page", "boilerplate_only"}


def is_permanent_fetch_error(fetch_error: Optional[str]) -> bool:
    kind, _, reason = (fetch_error or "").partition(":")
    return kind == "blocked" or (kind == "bad" and reason in _PERMANENT_BAD)

# A row the AI failed to extract this many times becomes status 'failed' and
# leaves the enrichment queue. The queue is ordered by id, so without this an
# unparseable row is retried first on every run, forever, and one bad item in a
# batch of 15 costs ~14 requests through the recursive halving.
MAX_ENRICH_ATTEMPTS = 3

# remote / hybrid / onsite are the only values the central store accepts. The AI's
# remote_policy came back as 20 different words (on-site/office/no/field/flexible/
# unknown/...), ~17% of them outside that set, and the push path silently turned
# every one of them into "onsite" — asserting onsite for jobs nobody knows about.
# Keys are lower-cased with '-' and '_' collapsed to a single space (see below).
_WORKPLACE_ALIASES = {
    "remote": "remote", "fully remote": "remote", "remote first": "remote", "wfh": "remote",
    "work from home": "remote", "telecommute": "remote", "telecommuting": "remote", "anywhere": "remote",
    "hybrid": "hybrid", "hybrid remote": "hybrid", "remote hybrid": "hybrid", "partially remote": "hybrid",
    "onsite": "onsite", "on site": "onsite", "in person": "onsite", "in office": "onsite",
    "office": "onsite", "office based": "onsite", "office first": "onsite", "field": "onsite",
    "no": "onsite", "no remote": "onsite", "not remote": "onsite",
}


def normalize_workplace(value) -> Optional[str]:
    """
    "remote", "hybrid", "onsite", or None when the value says nothing usable
    ("unknown", "not specified", "flexible", "", None). None means "leave the
    stored value alone" — never "onsite".
    """
    if not value:
        return None
    key = " ".join(str(value).lower().replace("-", " ").replace("_", " ").split())
    return _WORKPLACE_ALIASES.get(key)


# Explicit hybrid wording in a JD. Not a bare "hybrid": "hybrid cloud", "hybrid
# app", "hybrid mode/setup/model" are tech, not a work arrangement. "3 days a week
# in the office" / "2 days from office" count; five days a week does not.
_JD_HYBRID = re.compile(
    r"\bhybrid[- ](?:work(?:ing)?|role|position|arrangement|schedule|policy|opportunity|basis|job|office|employee)\b"
    r"|\(hybrid\)"
    r"|\b(?:[1-4]|one|two|three|four)\s*(?:(?:-|–|to|or)\s*(?:[1-4]|two|three|four)\s*)?days?\s+"
    r"(?:a\s+|per\s+|each\s+|of\s+the\s+)?(?:week\s+)?(?:in|at|from)\s+(?:the\s+|our\s+)?(?:office|site|campus)\b"
    r"|\bwork(?:ing)?\s+from\s+(?:the\s+)?office\s+(?:for\s+)?(?:[1-4]|one|two|three|four)\s*(?:(?:-|–|to)\s*[1-4]\s*)?days\b",
    re.I,
)


def resolve_workplace(location_workplace: Optional[str], text: Optional[str], ai_policy=None,
                      stored: Optional[str] = None) -> str:
    """
    One workplace for the central store. The listing's own label (in the location
    string, e.g. IBM's "Bangalore, IN · Hybrid") wins; then explicit hybrid wording
    in the JD, which beats an AI "onsite" (or none) - every India job used to come
    out onsite; then the AI's remote_policy, then the stored value, then onsite.
    """
    if location_workplace in ("remote", "hybrid", "onsite"):
        return location_workplace
    ai = normalize_workplace(ai_policy)
    if ai != "remote" and _JD_HYBRID.search((text or "")[:30000]):
        return "hybrid"
    return ai or normalize_workplace(stored) or "onsite"


# The AI put USD/EUR on Indian jobs (9 of 20 audited) whose JDs quote rupees or
# no pay at all. A foreign symbol in the text leaves the AI's answer alone.
_INR_MARK = re.compile(r"₹|\bINR\b|\bLPA\b|\blakhs?\b|\bcrores?\b|\bRs\.?\s*\d", re.I)
_FOREIGN_MARK = re.compile(r"[$€£]|\b(?:USD|EUR|GBP|CAD|AUD|SGD|AED)\b")


def fix_currency(meta: Dict, country_code: Optional[str], text: Optional[str]) -> bool:
    """Sets meta["currency"] = "INR" for an Indian job the AI gave another currency; True if changed."""
    cur = meta.get("currency")
    if country_code != "IN" or not cur or str(cur).upper() == "INR":
        return False
    text = text or ""
    if _INR_MARK.search(text) or not _FOREIGN_MARK.search(text):
        meta["currency"] = "INR"
        return True
    return False


# Pipeline postings, not jobs: nothing to apply to, and they flood search results.
_NOT_A_JOB = re.compile(
    r"talent\s+(?:community|network|pool)|(?:spontaneous|unsolicited|open|general)\s+applications?"
    r"|future\s+opportunit(?:y|ies)|expression\s+of\s+interest|register\s+your\s+interest"
    r"|initiativbewerbung|candidature\s+spontan",
    re.I,
)


def is_not_a_job(title: Optional[str]) -> bool:
    return bool(_NOT_A_JOB.search(title or ""))


class SeededJob(Base):
    __tablename__ = "seeded_jobs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    fingerprint = Column(String(64), unique=True, index=True, nullable=False)
    company = Column(String(255), index=True, nullable=False)
    title = Column(String(255), nullable=False)
    url = Column(String(1024), nullable=False)
    location = Column(String(255), nullable=True)
    country_code = Column(String(2), index=True, nullable=True)
    country = Column(String(100), nullable=True)
    workplace = Column(String(50), default="onsite")
    raw_description = Column(Text, nullable=True)
    cleaned_description = Column(Text, nullable=True)
    structured_metadata = Column(Text, nullable=True)
    status = Column(String(50), default="enriched")
    # Set once the central API accepted the row; NULL rows are retried every run.
    pushed_at = Column(DateTime, nullable=True)
    # Consecutive discovery runs in which the company's board no longer listed this job.
    missed_runs = Column(Integer, default=0)
    # Set when the close rule fires (see record_company_sightings); cleared if the job reappears.
    closed_at = Column(DateTime, nullable=True)
    # Last discovery run whose board listed this job.
    last_seen_at = Column(DateTime, nullable=True)
    # When last_seen_at was last copied to Postgres jobs.last_verified_at.
    verified_synced_at = Column(DateTime, nullable=True)
    # Provider id from providers.json ("greenhouse", "darwinbox", ...).
    ats_provider = Column(String(32), nullable=True)
    # Last fetch failure ("blocked:<403|waf>", "uncertain:<timeout|...>", "bad:<reason>",
    # "throttled"); NULL after a good fetch.
    fetch_error = Column(String(64), nullable=True)
    # Failed fetches since the last good one; MAX_FETCH_ATTEMPTS turns the row 'failed'.
    fetch_attempts = Column(Integer, default=0)
    # AI extractions that came back without usable metadata; MAX_ENRICH_ATTEMPTS
    # turns the row 'failed'. Reset when a new raw_description arrives.
    enrich_attempts = Column(Integer, default=0)
    # schema.org JobPosting datePosted / validThrough as the page gave them (JSON-LD tier).
    date_posted = Column(String(32), nullable=True)
    valid_through = Column(String(32), nullable=True)
    # Evergreen-slot sampling (SEEDER_SLOT_SAMPLE=1): id of the row whose JD was copied
    # here instead of fetching. Revert: see runner.SlotSampler.
    inferred_from = Column(Integer, nullable=True)
    # JD fetch / AI / push scope (database.geo.jd_tier, the India gate): 1 India or
    # remote open to India, 2 waiting for its JD to place it (or a widened target
    # country), 3 out of scope. A tier-3 row is stored with status 'listed' and never
    # fetched, enriched or pushed until it is requested (jd_requests) or its tier changes.
    jd_tier = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class CompanyRun(Base):
    """Outcome of each company's most recent board discovery; drives the heavy tier."""
    __tablename__ = "company_runs"
    company = Column(String(255), primary_key=True)
    last_run_at = Column(DateTime, nullable=False)
    jobs_found = Column(Integer, default=0)   # from the last successful run
    seconds = Column(Integer, default=0)      # wall-clock of the last run
    ok = Column(Integer, default=1)           # 0 when the last run failed or returned nothing

class CrawlRun(Base):
    """One company's board discovery in one run: what was fetched against what the source reported."""
    __tablename__ = "crawl_runs"
    id = Column(Integer, primary_key=True, autoincrement=True)
    run_at = Column(DateTime, nullable=False, index=True)
    company = Column(String(255), index=True, nullable=False)
    provider = Column(String(32), nullable=True)
    fetched = Column(Integer, default=0)          # postings the bridge returned (before title filtering)
    reported = Column(Integer, nullable=True)     # the source's own total; NULL when it exposes none
    truncated = Column(Integer, default=0)        # provider flag, or fetched < 95% of reported
    slices = Column(Integer, nullable=True)       # queries the board was split into (providers/_slicing.mjs)
    seconds = Column(Integer, default=0)
    ok = Column(Integer, default=1)


class JdRequest(Base):
    """An on-demand JD fetch for a listing outside the proactive tiers (e.g. a user opened a tier-3 job)."""
    __tablename__ = "jd_requests"
    id = Column(Integer, primary_key=True, autoincrement=True)
    fingerprint = Column(String(64), index=True, nullable=False)
    requested_at = Column(DateTime, nullable=False, default=lambda: datetime.now(timezone.utc))
    fulfilled_at = Column(DateTime, nullable=True)  # set once the row was requeued for fetching


class JobRaw(Base):
    """
    The raw payload behind a row's JD (detail JSON, slimmed HTML, JSON-LD source,
    browser answer or inline card text), zlib-compressed, so a parser fix can be
    re-applied with scripts/reclean.py instead of a refetch. One row per job: the
    latest fetch replaces it. Bounded by SEEDER_RAW_MAX_KB and SEEDER_RAW_RETENTION_DAYS.
    """
    __tablename__ = "job_raw"
    job_id = Column(Integer, primary_key=True)              # seeded_jobs.id
    tier = Column(String(16), nullable=False)               # inline / detail / jsonld / http / browser
    fetched_at = Column(DateTime, nullable=False, index=True)
    content_type = Column(String(64), nullable=True)
    raw_blob = Column(LargeBinary, nullable=True)           # zlib(payload utf-8)
    latency_ms = Column(Integer, nullable=True)             # the whole fetch_jd_two_tier call


# Compressed payloads above this many KiB are not stored (0 turns raw storage off).
RAW_MAX_KB = int(os.environ.get("SEEDER_RAW_MAX_KB", "64"))
# job_raw rows older than this many days are pruned by prune_raw (0 keeps them).
RAW_RETENTION_DAYS = int(os.environ.get("SEEDER_RAW_RETENTION_DAYS", "30"))


def pack_raw(payload: Optional[str]) -> Optional[bytes]:
    """zlib(payload), or None when there is nothing to store or it is over RAW_MAX_KB."""
    if not payload or RAW_MAX_KB <= 0:
        return None
    blob = zlib.compress(payload.encode("utf-8", errors="replace"), 6)
    return blob if len(blob) <= RAW_MAX_KB * 1024 else None


def unpack_raw(blob: Optional[bytes]) -> str:
    return zlib.decompress(blob).decode("utf-8", errors="replace") if blob else ""


def _put_raw(session, job_id: int, raw: Dict) -> None:
    blob = pack_raw(raw.get("payload"))
    if blob is None:
        return
    session.merge(JobRaw(job_id=job_id, tier=(raw.get("tier") or "unknown")[:16],
                         fetched_at=datetime.now(timezone.utc), content_type=raw.get("content_type"),
                         raw_blob=blob, latency_ms=raw.get("latency_ms")))


def prune_raw(session_factory, days: Optional[int] = None) -> int:
    """Deletes job_raw rows fetched more than `days` (default RAW_RETENTION_DAYS) ago."""
    days = RAW_RETENTION_DAYS if days is None else days
    if days <= 0:
        return 0
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    with session_factory() as session:
        n = session.query(JobRaw).filter(JobRaw.fetched_at < cutoff).delete(synchronize_session=False)
        session.commit()
        return n


def get_engine(db_path: str = ".data/seeder.db"):
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    # The seeder and enricher containers write this file at the same time (hourly
    # discovery vs. the 10-minute enricher). WAL lets readers and one writer
    # proceed together, and the 60 s busy timeout makes a second writer wait
    # instead of failing with "database is locked".
    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False, "timeout": 60})

    @event.listens_for(engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=60000")
        cur.close()

    return engine

def init_db(db_path: str = ".data/seeder.db"):
    engine = get_engine(db_path)
    Base.metadata.create_all(bind=engine)
    # Ensure cleaned_description, country_code, and country columns exist on legacy databases
    try:
        from sqlalchemy import text
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE seeded_jobs ADD COLUMN cleaned_description TEXT"))
            conn.commit()
    except Exception:
        pass
    try:
        from sqlalchemy import text
        with engine.connect() as conn:
            conn.execute(text("ALTER TABLE seeded_jobs ADD COLUMN country_code VARCHAR(2)"))
            conn.execute(text("ALTER TABLE seeded_jobs ADD COLUMN country VARCHAR(100)"))
            conn.execute(text("CREATE INDEX IF NOT EXISTS ix_seeded_jobs_country_code ON seeded_jobs (country_code)"))
            conn.commit()
    except Exception:
        pass
    # Push-tracking and closure columns (one statement per try: a legacy database
    # may already have some of them).
    for ddl in (
        "ALTER TABLE seeded_jobs ADD COLUMN pushed_at DATETIME",
        "ALTER TABLE seeded_jobs ADD COLUMN missed_runs INTEGER DEFAULT 0",
        "ALTER TABLE seeded_jobs ADD COLUMN closed_at DATETIME",
        "ALTER TABLE seeded_jobs ADD COLUMN last_seen_at DATETIME",
        "ALTER TABLE seeded_jobs ADD COLUMN verified_synced_at DATETIME",
        "ALTER TABLE seeded_jobs ADD COLUMN ats_provider VARCHAR(32)",
        "ALTER TABLE seeded_jobs ADD COLUMN fetch_error VARCHAR(64)",
        "ALTER TABLE seeded_jobs ADD COLUMN fetch_attempts INTEGER DEFAULT 0",
        "ALTER TABLE seeded_jobs ADD COLUMN enrich_attempts INTEGER DEFAULT 0",
        "ALTER TABLE seeded_jobs ADD COLUMN date_posted VARCHAR(32)",
        "ALTER TABLE seeded_jobs ADD COLUMN valid_through VARCHAR(32)",
        "ALTER TABLE seeded_jobs ADD COLUMN inferred_from INTEGER",
        "ALTER TABLE seeded_jobs ADD COLUMN jd_tier INTEGER",
        "CREATE INDEX IF NOT EXISTS ix_seeded_jobs_company ON seeded_jobs (company)",
        # Every run filters on status ~8x (count_jobs_for_enrichment, get_db_stats,
        # the enrichment and push queries), which was ~8 scans of a 1 GB table.
        "CREATE INDEX IF NOT EXISTS ix_seeded_jobs_status ON seeded_jobs (status, id)",
    ):
        try:
            from sqlalchemy import text
            with engine.connect() as conn:
                conn.execute(text(ddl))
                conn.commit()
        except Exception:
            pass
    return sessionmaker(autocommit=False, autoflush=False, bind=engine)

def get_existing_fingerprints(session_factory, fingerprints: List[str]) -> Set[str]:
    if not fingerprints:
        return set()
    with session_factory() as session:
        # SQLite handles IN batches comfortably up to 999
        existing = set()
        chunk_size = 500
        for i in range(0, len(fingerprints), chunk_size):
            chunk = fingerprints[i:i + chunk_size]
            rows = session.query(SeededJob.fingerprint).filter(
                SeededJob.fingerprint.in_(chunk),
                SeededJob.status != 'discovered'
            ).all()
            for r in rows:
                existing.add(r[0])
        return existing

def upsert_job(session_factory, job_data: Dict) -> bool:
    """
    Inserts or updates one row. A failed fetch is passed with `fetch_error` set:
    it only bumps fetch_attempts/fetch_error/status ('discovered', or 'failed'
    after MAX_FETCH_ATTEMPTS) and never touches the stored description. A new
    raw_description clears the old enrichment and pushed_at, so the row is
    re-enriched and re-pushed. `raw` ({tier, content_type, payload, latency_ms})
    replaces the row's job_raw payload; date_posted / valid_through / inferred_from
    are stored when given.
    """
    with session_factory() as session:
        try:
            fp = job_data["fingerprint"]
            existing = session.query(SeededJob).filter(SeededJob.fingerprint == fp).first()
            meta_json = json.dumps(job_data.get("structured_metadata", {})) if isinstance(job_data.get("structured_metadata"), dict) else job_data.get("structured_metadata")
            
            location = job_data.get("location")
            country_code = job_data.get("country_code")
            country = job_data.get("country")
            # Both write paths (API and Postgres) read this column, so the AI's
            # free-text remote_policy is normalised here, once. An unusable value
            # leaves the stored workplace alone instead of claiming "onsite".
            workplace = normalize_workplace(job_data.get("workplace"))

            if (not country_code or not country) and location:
                cc, cname, inferred_wp = infer_country(location)
                if cc:
                    country_code = cc
                    country = cname
                if inferred_wp == 'remote' and workplace in (None, 'onsite'):
                    workplace = 'remote'

            fetch_error = job_data.get("fetch_error")
            if fetch_error:
                attempts = ((existing.fetch_attempts or 0) if existing else 0) + 1
                cap = MAX_PERMANENT_FETCH_ATTEMPTS if is_permanent_fetch_error(fetch_error) else MAX_FETCH_ATTEMPTS
                fail_status = "failed" if attempts >= cap else "discovered"
            extra = {k: job_data[k] for k in ("date_posted", "valid_through") if job_data.get(k)}
            if existing and fetch_error:
                existing.fetch_error = fetch_error[:64]
                existing.fetch_attempts = attempts
                existing.status = fail_status
                existing.updated_at = datetime.now(timezone.utc)
            elif existing:
                new_raw = job_data.get("raw_description")
                raw_changed = bool(new_raw) and new_raw != existing.raw_description
                if new_raw:
                    if raw_changed or job_data.get("inferred_from"):
                        existing.inferred_from = job_data.get("inferred_from")  # new fetched text clears a copy
                    if raw_changed:
                        existing.raw_description = new_raw
                        existing.cleaned_description = None
                        existing.structured_metadata = None
                        existing.pushed_at = None
                        existing.enrich_attempts = 0  # new text: the AI gets a fresh budget
                    existing.fetch_error = None
                    existing.fetch_attempts = 0
                if job_data.get("cleaned_description"):
                    existing.cleaned_description = job_data["cleaned_description"]
                if meta_json:
                    existing.structured_metadata = meta_json
                # A re-fetch that found the same text always arrives as
                # status='fetched' (see runner.save_fetch_result). Applying it would
                # demote an enriched row back to 'fetched' and re-queue it for AI it
                # does not need, so the enrichment it already has wins.
                demotes_enrichment = (
                    job_data.get("status") == "fetched" and existing.status == "enriched" and not raw_changed
                )
                if job_data.get("status") and not demotes_enrichment:
                    if job_data["status"] == "enriched" and existing.status == "fetched":
                        existing.pushed_at = None  # pushed rules-only (PUSH_UNENRICHED): push the AI metadata too
                    existing.status = job_data["status"]
                    if existing.status == "expired" and existing.closed_at is None:
                        existing.closed_at = datetime.now(timezone.utc)  # syncs the closure to Postgres
                if country_code:
                    existing.country_code = country_code
                if country:
                    existing.country = country
                if workplace:
                    existing.workplace = workplace
                if job_data.get("ats_provider"):
                    existing.ats_provider = job_data["ats_provider"]
                if job_data.get("jd_tier"):
                    existing.jd_tier = job_data["jd_tier"]
                existing.updated_at = datetime.now(timezone.utc)
            else:
                new_job = SeededJob(
                    fingerprint=fp,
                    company=job_data.get("company", "Unknown"),
                    title=job_data.get("title", "Unknown"),
                    url=job_data.get("url", ""),
                    location=location,
                    country_code=country_code,
                    country=country,
                    workplace=workplace or "onsite",  # the column's documented default
                    raw_description=job_data.get("raw_description"),
                    cleaned_description=job_data.get("cleaned_description"),
                    structured_metadata=meta_json,
                    status=fail_status if fetch_error else job_data.get("status", "enriched"),
                    ats_provider=job_data.get("ats_provider"),
                    fetch_error=fetch_error[:64] if fetch_error else None,
                    fetch_attempts=attempts if fetch_error else 0,
                    last_seen_at=datetime.now(timezone.utc),
                    closed_at=datetime.now(timezone.utc) if job_data.get("status") == "expired" else None,
                    inferred_from=job_data.get("inferred_from"),
                    jd_tier=job_data.get("jd_tier"),
                )
                session.add(new_job)
            row = existing or new_job
            for k, v in extra.items():
                setattr(row, k, v[:32])
            if job_data.get("raw"):
                session.flush()  # assigns new_job.id
                _put_raw(session, row.id, job_data["raw"])
            session.commit()
            return True
        except Exception as e:
            session.rollback()
            return False

def _enrichment_filter():
    # Only 'fetched' rows that are still open: expired, closed, requeued
    # ('discovered') and failed rows never go to the AI. A row the AI has already
    # failed on MAX_ENRICH_ATTEMPTS times is out too (see bump_enrich_attempts).
    return (
        SeededJob.status == "fetched",
        SeededJob.closed_at.is_(None),
        or_(SeededJob.enrich_attempts.is_(None), SeededJob.enrich_attempts < MAX_ENRICH_ATTEMPTS),
    )


def bump_enrich_attempts(session_factory, fingerprints: List[str]) -> int:
    """
    Counts one AI attempt that came back without usable metadata. A row that has
    burned MAX_ENRICH_ATTEMPTS becomes 'failed', which takes it out of the queue
    and makes scripts/export_bad_jds.py list it.
    """
    if not fingerprints:
        return 0
    failed = 0
    with session_factory() as session:
        for i in range(0, len(fingerprints), 500):
            for r in session.query(SeededJob).filter(SeededJob.fingerprint.in_(fingerprints[i:i + 500])).all():
                r.enrich_attempts = (r.enrich_attempts or 0) + 1
                if r.enrich_attempts >= MAX_ENRICH_ATTEMPTS and r.status == "fetched":
                    r.status = "failed"
                    failed += 1
        session.commit()
    return failed


def count_jobs_for_enrichment(session_factory) -> int:
    with session_factory() as session:
        return session.query(SeededJob).filter(*_enrichment_filter()).count()


def _enrichment_row(r) -> Dict:
    return {
        "id": r.id,
        "fingerprint": r.fingerprint,
        "company": r.company,
        "title": r.title,
        "url": r.url,
        "location": r.location,
        "workplace": r.workplace,
        "ats_provider": r.ats_provider,
        "raw_description": r.raw_description,
        "status": r.status
    }


def _with_site_facts(session, rows: List[Dict]) -> List[Dict]:
    """Adds "site_facts" (extractor.site_facts) to each row from its stored raw payload and JD header."""
    from extractor.site_facts import site_facts
    blobs = dict(session.query(JobRaw.job_id, JobRaw.raw_blob).filter(JobRaw.job_id.in_([r["id"] for r in rows])).all()) if rows else {}
    for r in rows:
        try:
            facts = site_facts({"location": r["location"], "raw_description": r["raw_description"],
                                "payload": unpack_raw(blobs.get(r["id"]))})
        except Exception as e:  # never block enrichment on a parser bug
            logging.getLogger(__name__).warning(f"site_facts failed on {r['fingerprint']}: {e!r}")
            facts = {}
        if facts:
            r["site_facts"] = facts
    return rows


def get_jobs_for_enrichment(session_factory, limit: int = 500, after_id: int = 0) -> List[Dict]:
    """
    One chunk (ordered by id, ids > after_id) of rows waiting for AI enrichment.
    Callers page with after_id = last chunk's last "id", so the whole backlog
    is never in memory at once.
    """
    with session_factory() as session:
        rows = session.query(SeededJob).filter(*_enrichment_filter(), SeededJob.id > after_id) \
            .order_by(SeededJob.id.asc()).limit(limit).all()
        return _with_site_facts(session, [_enrichment_row(r) for r in rows])


def iter_jobs_for_enrichment(session_factory, chunk: int = 500):
    """
    The enrichment queue in priority order, one chunk at a time: tier-1 rows (India,
    or remote open to India) first, newest (highest id) first within each half. Only enriched rows are pushed, and
    the old oldest-first order left the 20,087 city-level Accenture rows (found
    after the 10,000 country-only ones) behind a 160k-row backlog for good.
    """
    for india in (True, False):
        before = None
        while True:
            with session_factory() as session:
                q = session.query(SeededJob).filter(*_enrichment_filter())
                q = q.filter(or_(SeededJob.country_code == "IN", SeededJob.jd_tier == 1)) if india else q.filter(
                    or_(SeededJob.country_code.is_(None), SeededJob.country_code != "IN"),
                    or_(SeededJob.jd_tier.is_(None), SeededJob.jd_tier != 1))
                if before is not None:
                    q = q.filter(SeededJob.id < before)
                rows = _with_site_facts(session, [_enrichment_row(r) for r in q.order_by(SeededJob.id.desc()).limit(chunk).all()])
            if not rows:
                break
            before = rows[-1]["id"]
            yield rows


def get_jobs_to_refetch(session_factory, companies: Optional[List[str]] = None, limit: Optional[int] = None,
                        key=None) -> List[Dict]:
    """
    Open 'discovered' rows (a failed or requeued fetch), optionally for some companies
    (case-insensitive). With `key` (a priority function over the returned dicts,
    higher first) every candidate is ranked before `limit` applies.
    """
    from sqlalchemy import func
    with session_factory() as session:
        q = session.query(SeededJob).filter(SeededJob.status == "discovered", SeededJob.closed_at.is_(None))
        if companies:
            q = q.filter(func.lower(SeededJob.company).in_([c.strip().lower() for c in companies]))
        q = q.order_by(SeededJob.id.asc())
        if limit and key is None:
            q = q.limit(limit)
        rows = [
            {"fingerprint": r.fingerprint, "company": r.company, "title": r.title, "url": r.url,
             "location": r.location, "provider": r.ats_provider, "date_posted": r.date_posted,
             "created_at": r.created_at, "updated_at": r.updated_at}
            for r in q.all()
        ]
    if key is not None:
        rows.sort(key=key, reverse=True)
    return rows[:limit] if limit else rows



def plausible_posted_at(value, now=None):
    """The posting's own datePosted as ISO-8601 when plausible, else None.

    Career pages sometimes publish future or ancient dates (one ATS shows 2028), so
    anything after now or older than a year counts as unknown.
    """
    if not value:
        return None
    from datetime import datetime, timezone
    try:
        d = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    now = now or datetime.now(timezone.utc)
    if d > now or (now - d).days > 365:
        return None
    return d.isoformat()


def _row_for_sync(r) -> Dict:
    """
    One row as both central-store writers (API and Postgres) send it. seeded_jobs keeps
    the board's own strings; this is where they are normalised, once: the location
    (original kept as location_raw), its country (or remote_region for a remote job
    limited to another region), the workplace, and an AI currency that contradicts
    an Indian JD. raw_description is the employer's JD; cleaned_description is the
    AI's (optional) summary, and both go out. structured_metadata.rules carries the
    deterministic attributes (extractor/rules_extract.py), which also fill the AI's
    yoe and skill fields where the AI left them empty.
    """
    try:
        meta = json.loads(r.structured_metadata) if r.structured_metadata else {}
    except Exception:
        meta = {}
    meta = meta if isinstance(meta, dict) else {}
    hints = meta.pop("format_hints", None)  # seeder-local: applied to cleaned_description, never pushed
    text = r.raw_description or ""
    location, cc, location_wp = normalize_location(r.location)
    if cc is None:
        region = remote_region(location, text)
        if region in ("US", "CA", "GB"):
            cc = region
        elif region:
            meta["remote_region"] = region
    workplace = resolve_workplace(location_wp, text, meta.get("remote_policy"), r.workplace)
    if meta:
        meta["remote_policy"] = workplace
    if r.location and r.location != location:
        meta["location_raw"] = r.location
    fix_currency(meta, cc, text)
    # After the remote_policy check above, so a row without AI metadata still gets none.
    try:
        rules_extract.promote(meta, rules_extract.extract(r.title, text or r.cleaned_description, r.location))
    except Exception as e:  # an extractor bug must never stall the push queue
        logging.getLogger(__name__).warning(f"rules_extract failed on {r.fingerprint}: {e!r}")
    # The enricher's quality gate only ran on enriched rows. An unenriched row
    # (PUSH_UNENRICHED) still goes out as a listing, but never with a JD that fails it.
    raw = r.raw_description
    if raw and r.status != "enriched" and not assess(raw, r.title, r.company)["ok"]:
        raw = None
    return {
        "id": r.id,  # the key callers page on (see get_unpushed_jobs)
        "fingerprint": r.fingerprint,
        "company": r.company,
        "title": r.title,
        "url": r.url,
        "location": location,
        "location_raw": r.location,
        "country_code": cc,
        "workplace": workplace,
        "ats_provider": r.ats_provider,
        "raw_description": raw,
        "cleaned_description": apply_format_hints(repair(raw), hints) if raw else None,  # never a stored model text
        "format_hints": hints,
        "structured_metadata": meta,
        "date_posted": getattr(r, "date_posted", None),
    }


def push_unenriched() -> bool:
    """PUSH_UNENRICHED=1: push 'fetched' rows too, with rules-only metadata (see _row_for_sync)."""
    return os.environ.get("PUSH_UNENRICHED", "").strip().lower() in ("1", "true")


def get_unpushed_jobs(session_factory, limit: Optional[int] = None, after_id: int = 0) -> List[Dict]:
    """
    One page (ids > after_id, ordered by id) of enriched (and, with PUSH_UNENRICHED,
    fetched) still-open rows not yet written to the central store (API or Postgres). Callers page with
    after_id = last page's last "id": if the central store is unreachable the
    queue grows every run, and the whole of it does not fit in a 512 MB container.
    """
    with session_factory() as session:
        statuses = ("enriched", "fetched") if push_unenriched() else ("enriched",)
        query = session.query(SeededJob).filter(
            SeededJob.status.in_(statuses),
            SeededJob.pushed_at.is_(None),
            SeededJob.closed_at.is_(None),
            SeededJob.id > after_id,
        ).order_by(SeededJob.id.asc())
        if limit:
            query = query.limit(limit)
        return [_row_for_sync(r) for r in query.all()]


def flag_not_a_job(session_factory) -> int:
    """
    Marks open rows whose title is a talent community / spontaneous application /
    future-opportunities posting status 'not_a_job' and closes them, which takes
    them out of every queue and expires any copy already in Postgres (see
    get_unsynced_closures). Returns how many rows were flagged.
    """
    now = datetime.now(timezone.utc)
    with session_factory() as session:
        ids = [i for i, t in session.query(SeededJob.id, SeededJob.title).filter(
            SeededJob.status != "not_a_job", SeededJob.closed_at.is_(None)).yield_per(5000) if is_not_a_job(t)]
        for i in range(0, len(ids), 500):
            session.query(SeededJob).filter(SeededJob.id.in_(ids[i:i + 500])).update(
                {SeededJob.status: "not_a_job", SeededJob.closed_at: now}, synchronize_session=False)
        session.commit()
    return len(ids)


def get_unsynced_closures(session_factory) -> List[str]:
    """Fingerprints closed locally whose closure has not reached Postgres yet."""
    with session_factory() as session:
        rows = session.query(SeededJob.fingerprint).filter(
            SeededJob.closed_at.isnot(None),
            (SeededJob.pushed_at.is_(None)) | (SeededJob.pushed_at < SeededJob.closed_at),
        ).all()
        return [r[0] for r in rows]


def get_unsynced_sightings(session_factory) -> List[str]:
    """Pushed, open rows seen on their board again since last_verified_at was last refreshed."""
    with session_factory() as session:
        rows = session.query(SeededJob.fingerprint).filter(
            SeededJob.pushed_at.isnot(None),
            SeededJob.closed_at.is_(None),
            SeededJob.last_seen_at.isnot(None),
            (SeededJob.verified_synced_at.is_(None)) | (SeededJob.verified_synced_at < SeededJob.last_seen_at),
        ).all()
        return [r[0] for r in rows]


def _stamp(session_factory, fingerprints: List[str], column) -> int:
    if not fingerprints:
        return 0
    now = datetime.now(timezone.utc)
    with session_factory() as session:
        n = 0
        for i in range(0, len(fingerprints), 500):
            n += session.query(SeededJob).filter(SeededJob.fingerprint.in_(fingerprints[i:i + 500])).update(
                {column: now}, synchronize_session=False
            )
        session.commit()
        return n


def mark_pushed(session_factory, fingerprints: List[str]) -> int:
    """Stamps pushed_at on rows the central store accepted (also marks a closure as synced)."""
    return _stamp(session_factory, fingerprints, SeededJob.pushed_at)


def mark_verified_synced(session_factory, fingerprints: List[str]) -> int:
    return _stamp(session_factory, fingerprints, SeededJob.verified_synced_at)


def _as_utc(dt):
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def record_company_sightings(
    session_factory,
    company: str,
    seen_fingerprints,
    close_after_runs: int = 2,
    close_after_hours: float = 24.0,
) -> Dict[str, int]:
    """
    Compares one company's freshly discovered board with what is stored for it.
    `seen_fingerprints` is a set, or a {fingerprint: listing location} dict.

    A stored job the board lists gets last_seen_at = now (and is reopened if it
    had been closed). With a dict, a stored location the board now states
    differently is replaced (and the row re-pushed): the location is otherwise
    only written when a row is first discovered, so Accenture's 10,000 rows from
    the old country-only listing would say "India" forever, and Cognizant's
    "Unknown" ones would never get a city. A job the board no longer lists gets missed_runs + 1 and is
    closed once it has been missing for at least `close_after_runs` runs AND at
    least `close_after_hours` since it was last seen. Both conditions: an hourly
    schedule would otherwise close jobs after two hours, and some large boards
    return 97-99% of their postings on any single pull.

    Call this only for a company whose discovery succeeded and returned jobs.
    """
    now = datetime.now(timezone.utc)
    closed = reopened = 0
    with session_factory() as session:
        rows = session.query(SeededJob).filter(SeededJob.company == company).all()
        for r in rows:
            if r.fingerprint in seen_fingerprints:
                new_loc = seen_fingerprints.get(r.fingerprint) if isinstance(seen_fingerprints, dict) else None
                new_loc = (new_loc or "").strip()
                if new_loc and new_loc.lower() != "unknown" and new_loc != r.location:
                    r.location = new_loc[:255]
                    r.country_code, r.country, _ = infer_country(new_loc)
                    r.pushed_at = None
                # A posting whose own page says it is closed (or is not a job) stays closed even while the board lists it.
                if r.closed_at is not None and r.status not in ("expired", "not_a_job"):
                    r.closed_at = None
                    r.pushed_at = None  # write it back to Postgres as active
                    reopened += 1
                r.missed_runs = 0
                r.last_seen_at = now
            elif r.closed_at is None:
                r.missed_runs = (r.missed_runs or 0) + 1
                last_seen = _as_utc(r.last_seen_at or r.updated_at or r.created_at) or now
                if r.missed_runs >= close_after_runs and (now - last_seen).total_seconds() >= close_after_hours * 3600:
                    r.closed_at = now
                    closed += 1
        session.commit()
    return {"closed": closed, "reopened": reopened}


def record_company_run(session_factory, company: str, jobs_found: int, seconds: float, ok: bool) -> None:
    """Stores a company's discovery outcome. A failed run keeps the last good job count."""
    with session_factory() as session:
        row = session.get(CompanyRun, company)
        if row is None:
            row = CompanyRun(company=company, jobs_found=0, seconds=0, ok=1, last_run_at=datetime.now(timezone.utc))
            session.add(row)
        row.last_run_at = datetime.now(timezone.utc)
        row.seconds = int(round(seconds))
        row.ok = 1 if ok else 0
        if ok:
            row.jobs_found = jobs_found
        session.commit()


def get_company_runs(session_factory) -> Dict[str, Dict]:
    with session_factory() as session:
        return {
            r.company: {"jobs_found": r.jobs_found or 0, "seconds": r.seconds or 0, "ok": bool(r.ok), "last_run_at": r.last_run_at}
            for r in session.query(CompanyRun).all()
        }


_DIGITS = re.compile(r"\d")


def normalize_title(title: Optional[str]) -> str:
    """Lowercase words, minus digit-bearing tokens (req ids, years) and punctuation:
    'Sr. Engineer - Payments (R-12345)' -> 'sr engineer payments'.
    Same rule as feat/sighting-history's evergreen slots."""
    words = " ".join(t for t in (title or "").lower().split() if not _DIGITS.search(t))
    return " ".join(re.sub(r"\W+", " ", words).split())


def jd_hash(text: Optional[str]) -> str:
    return hashlib.sha1((text or "").encode("utf-8")).hexdigest()


def get_company_jd_samples(session_factory, company: str, k: int) -> Dict[str, List]:
    """
    normalize_title -> [(jd_hash, fingerprint), ...] of the first `k` fetched (not
    inferred) open rows per title at `company`, by id. Feeds runner.SlotSampler.
    """
    out: Dict[str, List] = {}
    with session_factory() as session:
        q = session.query(SeededJob.fingerprint, SeededJob.title, SeededJob.raw_description).filter(
            SeededJob.company == company, SeededJob.status.in_(("fetched", "enriched")),
            SeededJob.closed_at.is_(None), SeededJob.inferred_from.is_(None),
            SeededJob.raw_description.isnot(None)).order_by(SeededJob.id.asc())
        for fp, title, raw in q.yield_per(500):
            group = out.setdefault(normalize_title(title), [])
            if len(group) < k:
                group.append((jd_hash(raw), fp))
    return out


def get_job_text(session_factory, fingerprint: str):
    """(id, raw_description) of one row, or None."""
    with session_factory() as session:
        r = session.query(SeededJob.id, SeededJob.raw_description).filter(SeededJob.fingerprint == fingerprint).first()
        return (r[0], r[1]) if r else None


def get_db_stats(session_factory) -> Dict[str, int]:
    """
    Returns counts of jobs grouped by status.
    """
    with session_factory() as session:
        total = session.query(SeededJob).count()
        fetched = session.query(SeededJob).filter(SeededJob.status == "fetched").count()
        enriched = session.query(SeededJob).filter(SeededJob.status == "enriched").count()
        pushed = session.query(SeededJob).filter(SeededJob.pushed_at.isnot(None)).count()
        closed = session.query(SeededJob).filter(SeededJob.closed_at.isnot(None)).count()
        listed = session.query(SeededJob).filter(SeededJob.status == "listed").count()
        return {"total": total, "fetched": fetched, "enriched": enriched, "pushed": pushed, "closed": closed, "listed": listed}



def get_known_fingerprints(session_factory, fingerprints: List[str]) -> Set[str]:
    """The fingerprints stored in any status (get_existing_fingerprints skips 'discovered')."""
    known: Set[str] = set()
    with session_factory() as session:
        for i in range(0, len(fingerprints), 500):
            chunk = fingerprints[i:i + 500]
            known.update(r[0] for r in session.query(SeededJob.fingerprint).filter(SeededJob.fingerprint.in_(chunk)))
    return known


def save_listed_jobs(session_factory, jobs: List[Dict]) -> int:
    """
    Stores new tier-3 listings (title, url, location, date) as status 'listed': no
    JD fetch, no AI, never pushed, but closure detection and on-demand requests
    (jd_requests) see them. Fingerprints already stored are skipped.
    """
    if not jobs:
        return 0
    known = get_known_fingerprints(session_factory, [j["fingerprint"] for j in jobs])
    now = datetime.now(timezone.utc)
    added = 0
    with session_factory() as session:
        for j in jobs:
            if j["fingerprint"] in known:
                continue
            known.add(j["fingerprint"])
            cc, cname, wp = infer_country(j.get("location"))
            posted = j.get("date_posted")
            session.add(SeededJob(
                fingerprint=j["fingerprint"], company=j.get("company", "Unknown"), title=(j.get("title") or "Unknown")[:255],
                url=j.get("url", ""), location=(j.get("location") or None) and j["location"][:255],
                country_code=cc, country=cname, workplace=wp or "onsite", status="listed",
                ats_provider=j.get("provider"), jd_tier=j.get("jd_tier", 3), last_seen_at=now,
                date_posted=posted[:32] if isinstance(posted, str) else None,
            ))
            added += 1
        session.commit()
    return added


def record_crawl_run(session_factory, company: str, provider: Optional[str], fetched: int,
                     reported: Optional[int], truncated: bool, slices: Optional[int], seconds: float, ok: bool) -> None:
    with session_factory() as session:
        session.add(CrawlRun(
            run_at=datetime.now(timezone.utc), company=company, provider=provider, fetched=fetched,
            reported=reported, truncated=1 if truncated else 0, slices=slices, seconds=int(round(seconds)), ok=1 if ok else 0,
        ))
        session.commit()


def add_jd_requests(session_factory, fingerprints: List[str]) -> int:
    """Queues on-demand JD fetches (the hosted API will call this through the seeder later)."""
    with session_factory() as session:
        for fp in fingerprints:
            session.add(JdRequest(fingerprint=fp))
        session.commit()
    return len(fingerprints)


def apply_jd_requests(session_factory, extra_fingerprints=()) -> int:
    """
    Requeues every requested listing: pending jd_requests rows plus `extra_fingerprints`
    (from the hosted API). A 'listed' row becomes 'discovered', which the next
    discovery or --refetch fetches and enriches. A request whose row is not stored
    yet stays pending. Returns how many rows were requeued.
    """
    now = datetime.now(timezone.utc)
    with session_factory() as session:
        pending = session.query(JdRequest).filter(JdRequest.fulfilled_at.is_(None)).all()
        fps = {r.fingerprint for r in pending} | set(extra_fingerprints)
        if not fps:
            return 0
        rows = session.query(SeededJob).filter(SeededJob.fingerprint.in_(list(fps))).all()
        found = {r.fingerprint for r in rows}
        requeued = 0
        for r in rows:
            if r.status == "listed":
                r.status = "discovered"
                r.fetch_attempts = 0
                requeued += 1
        for req in pending:
            if req.fingerprint in found:
                req.fulfilled_at = now
        session.commit()
    return requeued


def promote_listed(session_factory, company: str, tier_of) -> int:
    """
    Re-tiers a company's 'listed' rows with `tier_of(location)` and requeues
    ('discovered') those now in tier 1 or 2, e.g. after the target countries
    changed. Returns how many were requeued.
    """
    n = 0
    with session_factory() as session:
        for r in session.query(SeededJob).filter(SeededJob.company == company, SeededJob.status == "listed",
                                                 SeededJob.closed_at.is_(None)).all():
            tier = tier_of(r.location)
            if tier != r.jd_tier:
                r.jd_tier = tier
            if tier <= 2:
                r.status = "discovered"
                n += 1
        session.commit()
    return n


def company_presence_map(session_factory, companies: Optional[Iterable[str]] = None,
                         extra: Iterable[Tuple[str, Optional[str]]] = ()) -> Dict[str, Tuple[bool, bool]]:
    """
    {company: (has an Indian listing, India-only)} (database.geo.company_presence) over the
    stored rows of `companies` (None: every company) plus `extra` (company, location) pairs
    not stored yet, e.g. a board's new listings.
    """
    from sqlalchemy import func
    counts: Dict[str, Counter] = defaultdict(Counter)
    names = None if companies is None else sorted({c for c in companies if c})
    with session_factory() as session:
        for i in range(0, len(names), 500) if names is not None else [None]:
            q = session.query(SeededJob.company, SeededJob.location, func.count()) \
                .group_by(SeededJob.company, SeededJob.location)
            if i is not None:
                q = q.filter(SeededJob.company.in_(names[i:i + 500]))
            for company, location, n in q:
                counts[company][location] += n
    for company, location in extra:
        counts[company][location] += 1
    return {c: company_presence(cnt.items()) for c, cnt in counts.items()}


def retier_open_rows(session_factory, target_countries=()) -> int:
    """
    Re-applies the India gate (database.geo.jd_tier) to every open row still waiting to be
    fetched, enriched or pushed, so rows stored before the gate (or whose company changed)
    are not: a row now in tier 3 becomes 'listed'. Fetched rows are judged with their JD.
    Left alone: on-demand requests ('discovered' + tier 3) and rows the gate already kept
    on their JD or detail locations (tier 1 with no usable location). Returns how many rows
    were set aside.
    """
    presence = company_presence_map(session_factory)
    statuses = ("discovered", "fetched", "enriched")
    open_rows = (SeededJob.status.in_(statuses), SeededJob.pushed_at.is_(None), SeededJob.closed_at.is_(None))
    tiers: Dict[int, int] = {}
    with session_factory() as session:
        rows = session.query(SeededJob.id, SeededJob.company, SeededJob.location, SeededJob.status,
                             SeededJob.jd_tier).filter(*open_rows).all()
        need_text = []
        for rid, company, location, status, tier in rows:
            cls = classify_location(location)[0]
            if (status == "discovered" and tier == 3) or (tier == 1 and cls in ("placeless", "ambiguous")):
                continue
            if status != "discovered" and cls in ("remote", "placeless", "ambiguous"):
                need_text.append((rid, company, location))
                continue
            tiers[rid] = jd_tier(location, target_countries, None, None, *presence.get(company, (False, False)))
        for i in range(0, len(need_text), 500):
            chunk = need_text[i:i + 500]
            texts = dict(session.query(SeededJob.id, SeededJob.raw_description)
                         .filter(SeededJob.id.in_([r[0] for r in chunk])))
            for rid, company, location in chunk:
                tiers[rid] = jd_tier(location, target_countries, texts.get(rid) or "", [],
                                     *presence.get(company, (False, False)))
        by_tier: Dict[int, List[int]] = defaultdict(list)
        current = {r[0]: r[4] for r in rows}
        for rid, tier in tiers.items():
            if tier == 3 or tier != current.get(rid):
                by_tier[tier].append(rid)
        for tier, ids in by_tier.items():
            values = {SeededJob.jd_tier: tier, **({SeededJob.status: "listed"} if tier == 3 else {})}
            for i in range(0, len(ids), 500):
                session.query(SeededJob).filter(SeededJob.id.in_(ids[i:i + 500]), *open_rows) \
                    .update(values, synchronize_session=False)
        session.commit()
    return len(by_tier.get(3, ()))
