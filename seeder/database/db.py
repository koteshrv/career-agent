"""
database/db.py — Lightweight SQLite persistence for career-agent-seeder
"""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Set

from sqlalchemy import Column, Integer, String, Text, DateTime, create_engine, event
from sqlalchemy.orm import declarative_base, sessionmaker

try:
    from .geo import infer_country
except ImportError:
    from database.geo import infer_country

Base = declarative_base()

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
        "CREATE INDEX IF NOT EXISTS ix_seeded_jobs_company ON seeded_jobs (company)",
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
    with session_factory() as session:
        try:
            fp = job_data["fingerprint"]
            existing = session.query(SeededJob).filter(SeededJob.fingerprint == fp).first()
            meta_json = json.dumps(job_data.get("structured_metadata", {})) if isinstance(job_data.get("structured_metadata"), dict) else job_data.get("structured_metadata")
            
            location = job_data.get("location")
            country_code = job_data.get("country_code")
            country = job_data.get("country")
            workplace = job_data.get("workplace", "onsite")

            if (not country_code or not country) and location:
                cc, cname, inferred_wp = infer_country(location)
                if cc:
                    country_code = cc
                    country = cname
                if inferred_wp == 'remote' and workplace == 'onsite':
                    workplace = 'remote'

            if existing:
                if job_data.get("raw_description"):
                    existing.raw_description = job_data["raw_description"]
                if job_data.get("cleaned_description"):
                    existing.cleaned_description = job_data["cleaned_description"]
                if meta_json:
                    existing.structured_metadata = meta_json
                if job_data.get("status"):
                    existing.status = job_data["status"]
                if country_code:
                    existing.country_code = country_code
                if country:
                    existing.country = country
                if workplace:
                    existing.workplace = workplace
                if job_data.get("ats_provider"):
                    existing.ats_provider = job_data["ats_provider"]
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
                    workplace=workplace,
                    raw_description=job_data.get("raw_description"),
                    cleaned_description=job_data.get("cleaned_description"),
                    structured_metadata=meta_json,
                    status=job_data.get("status", "enriched"),
                    ats_provider=job_data.get("ats_provider"),
                    last_seen_at=datetime.now(timezone.utc),
                )
                session.add(new_job)
            session.commit()
            return True
        except Exception as e:
            session.rollback()
            return False

def get_jobs_for_enrichment(session_factory, limit: Optional[int] = None) -> List[Dict]:
    """
    Retrieves jobs from SQLite that have raw JD text fetched but have not yet been enriched with AI metadata.
    """
    with session_factory() as session:
        query = session.query(SeededJob).filter(
            (SeededJob.status == "fetched") | 
            (SeededJob.structured_metadata.is_(None) & SeededJob.raw_description.isnot(None))
        ).order_by(SeededJob.id.asc())
        if limit:
            query = query.limit(limit)
        rows = query.all()
        return [
            {
                "fingerprint": r.fingerprint,
                "company": r.company,
                "title": r.title,
                "url": r.url,
                "location": r.location,
                "workplace": r.workplace,
                "raw_description": r.raw_description,
                "status": r.status
            }
            for r in rows
        ]

def _row_for_sync(r) -> Dict:
    try:
        meta = json.loads(r.structured_metadata) if r.structured_metadata else {}
    except Exception:
        meta = {}
    return {
        "fingerprint": r.fingerprint,
        "company": r.company,
        "title": r.title,
        "url": r.url,
        "location": r.location,
        "country_code": r.country_code,
        "workplace": r.workplace,
        "ats_provider": r.ats_provider,
        "raw_description": r.raw_description,
        "cleaned_description": r.cleaned_description,
        "structured_metadata": meta if isinstance(meta, dict) else {},
    }


def get_unpushed_jobs(session_factory, limit: Optional[int] = None) -> List[Dict]:
    """Enriched, still-open rows not yet written to the central store (API or Postgres)."""
    with session_factory() as session:
        query = session.query(SeededJob).filter(
            SeededJob.status == "enriched",
            SeededJob.pushed_at.is_(None),
            SeededJob.closed_at.is_(None),
        ).order_by(SeededJob.id.asc())
        if limit:
            query = query.limit(limit)
        return [_row_for_sync(r) for r in query.all()]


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
    seen_fingerprints: Set[str],
    close_after_runs: int = 2,
    close_after_hours: float = 24.0,
) -> Dict[str, int]:
    """
    Compares one company's freshly discovered board with what is stored for it.

    A stored job the board lists gets last_seen_at = now (and is reopened if it
    had been closed). A job the board no longer lists gets missed_runs + 1 and is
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
                if r.closed_at is not None:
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
        return {"total": total, "fetched": fetched, "enriched": enriched, "pushed": pushed, "closed": closed}

