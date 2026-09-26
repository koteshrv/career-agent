"""
database/db.py — Lightweight SQLite persistence for career-agent-seeder
"""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Set

from sqlalchemy import Column, Integer, String, Text, DateTime, create_engine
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
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

def get_engine(db_path: str = ".data/seeder.db"):
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    return create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})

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
            rows = session.query(SeededJob.fingerprint).filter(SeededJob.fingerprint.in_(chunk)).all()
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

def get_db_stats(session_factory) -> Dict[str, int]:
    """
    Returns counts of jobs grouped by status.
    """
    with session_factory() as session:
        total = session.query(SeededJob).count()
        fetched = session.query(SeededJob).filter(SeededJob.status == "fetched").count()
        enriched = session.query(SeededJob).filter(SeededJob.status == "enriched").count()
        return {"total": total, "fetched": fetched, "enriched": enriched}

