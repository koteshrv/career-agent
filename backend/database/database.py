from sqlalchemy import create_engine, event
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker

from backend.core.config import config

SQLALCHEMY_DATABASE_URL = config["database_url"]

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
                if "cerebras_api_key" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN cerebras_api_key TEXT"))
                if "cerebras_model" not in cols:
                    conn.execute(text("ALTER TABLE settings ADD COLUMN cerebras_model TEXT DEFAULT 'llama3.1-8b'"))
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning(f"Schema migration check skipped: {e}")

