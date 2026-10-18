from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker

from backend.core.config import config

SQLALCHEMY_DATABASE_URL = config["database_url"]
if SQLALCHEMY_DATABASE_URL.startswith("sqlite:///"):
    # SQLite creates the file but not its directory (.data/ on a fresh checkout).
    Path(SQLALCHEMY_DATABASE_URL[len("sqlite:///"):]).parent.mkdir(parents=True, exist_ok=True)

engine = create_engine(
    SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False}
)

@event.listens_for(engine, "connect")
def set_sqlite_pragma(dbapi_connection, connection_record):
    if SQLALCHEMY_DATABASE_URL.startswith("sqlite"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

def ensure_db_schema():
    """Ensure missing columns in existing SQLite tables are added non-destructively."""
    from sqlalchemy import text
    try:
        with engine.begin() as conn:
            cols = [row[1] for row in conn.execute(text("PRAGMA table_info(settings)")).fetchall()]
            if cols:
                if "resume_text" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN resume_text TEXT"))
                if "excludes" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN excludes TEXT"))
                if "location_prefs" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN location_prefs TEXT"))
                if "onboarding_completed" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN onboarding_completed BOOLEAN DEFAULT 0"))
                if "cerebras_api_key" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN cerebras_api_key TEXT"))
                if "cerebras_model" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN cerebras_model TEXT DEFAULT 'llama3.1-8b'"))
                if "crowdsource_delta_sync" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN crowdsource_delta_sync BOOLEAN DEFAULT 1"))
                if "alert_min_score" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN alert_min_score INTEGER DEFAULT 75"))
                if "max_eval_per_run" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN max_eval_per_run INTEGER DEFAULT 200"))
                if "ollama_url" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN ollama_url TEXT DEFAULT 'http://localhost:11434'"))
                if "ollama_model" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN ollama_model TEXT DEFAULT 'llama3'"))
            
            job_cols = [row[1] for row in conn.execute(text("PRAGMA table_info(jobs)")).fetchall()]
            if job_cols:
                if "job_fingerprint" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN job_fingerprint TEXT"))
                if "apply_url" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN apply_url TEXT"))
                if "ats_provider" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN ats_provider TEXT"))
                if "workplace_type" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN workplace_type TEXT DEFAULT 'onsite'"))
                if "country_code" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN country_code TEXT"))
                if "employment_type" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN employment_type TEXT DEFAULT 'full_time'"))
                if "raw_description" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN raw_description TEXT"))
                if "structured_metadata" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN structured_metadata TEXT"))
                if "legitimacy_tier" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN legitimacy_tier TEXT"))
                if "last_verified_at" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN last_verified_at DATETIME"))
                if "alerted_at" not in job_cols:
                    conn.execute(text("ALTER TABLE jobs ADD COLUMN alerted_at DATETIME"))
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning(f"Schema migration check skipped: {e}")

