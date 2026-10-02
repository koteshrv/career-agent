#!/usr/bin/env python3
"""
import_seeder_to_pg.py — Bulk import jobs from seeder.db (SQLite) into PostgreSQL (jobs table)

Usage:
  python3 import_seeder_to_pg.py

Environment Variables (Optional):
  SQLITE_PATH   - Path to SQLite seeder.db (default: auto-detected)
  DATABASE_URL  - PostgreSQL connection URI (default: auto-built from api/.env)
"""

import os
import sys
import json
import uuid
import sqlite3
from pathlib import Path
from urllib.parse import urlparse

# Check psycopg2 dependency
try:
    import psycopg2
    from psycopg2.extras import execute_values
except ImportError:
    print("Error: psycopg2 is required. Please install it with:\n  pip install psycopg2-binary", file=sys.stderr)
    sys.exit(1)

# 1. Resolve SQLite Database Path
sqlite_candidates = [
    os.getenv("SQLITE_PATH"),
    str(Path(__file__).parent / "data" / "seeder.db"),
    str(Path(__file__).parent / "seeder" / "data" / "seeder.db"),
    str(Path(__file__).resolve().parents[1] / "seeder" / "data" / "seeder.db"),
    "data/seeder.db",
    ".data/seeder.db",
    "seeder.db",
]

sqlite_path = None
for candidate in sqlite_candidates:
    if candidate and os.path.exists(candidate) and os.path.getsize(candidate) > 0:
        sqlite_path = os.path.abspath(candidate)
        break

if not sqlite_path:
    print("Error: Could not locate seeder.db.", file=sys.stderr)
    print("Please specify SQLITE_PATH='/path/to/seeder.db' python3 import_seeder_to_pg.py", file=sys.stderr)
    sys.exit(1)

# 2. Resolve PostgreSQL Connection URI
database_url = os.getenv("DATABASE_URL")
if not database_url:
    # Try finding DB_PASSWORD from api/.env
    env_candidates = [
        Path(__file__).parent / "api" / ".env",
        Path(__file__).parent.parent / "api" / ".env",
        Path.home() / "career-agent-infra" / "api" / ".env",
    ]
    for env_file in env_candidates:
        if env_file.exists():
            for line in env_file.read_text().splitlines():
                line = line.strip()
                if line.startswith("DB_PASSWORD="):
                    db_pass = line.split("=", 1)[1].strip().strip("'\"")
                    database_url = f"postgresql://careeragent:{db_pass}@127.0.0.1:5432/careeragent"
                    break
        if database_url:
            break

if not database_url:
    print("Error: DATABASE_URL not set and api/.env not found.", file=sys.stderr)
    print("Example: DATABASE_URL='postgresql://careeragent:pass@127.0.0.1:5432/careeragent' python3 import_seeder_to_pg.py", file=sys.stderr)
    sys.exit(1)

def detect_ats_provider(url: str) -> str:
    try:
        host = urlparse(url).netloc.lower()
        if "greenhouse.io" in host: return "greenhouse"
        if "lever.co" in host: return "lever"
        if "myworkdayjobs.com" in host: return "workday"
        if "smartrecruiters.com" in host: return "smartrecruiters"
        if "ashbyhq.com" in host: return "ashby"
        if "oraclecloud.com" in host: return "oracle"
        if "icims.com" in host: return "icims"
        return "custom"
    except Exception:
        return "custom"

print(f"[*] SQLite source: {sqlite_path}")
print(f"[*] Target DB:     {database_url.split('@')[-1]}")

s_conn = sqlite3.connect(sqlite_path)
s_conn.row_factory = sqlite3.Row
s_cur = s_conn.cursor()

# Check table schema
s_cur.execute("PRAGMA table_info(seeded_jobs)")
columns = [row["name"] for row in s_cur.fetchall()]
has_cleaned_desc = "cleaned_description" in columns
# Jobs the seeder saw disappear from their board are not imported.
open_filter = " AND closed_at IS NULL" if "closed_at" in columns else ""

s_cur.execute(f"SELECT COUNT(*) FROM seeded_jobs WHERE raw_description IS NOT NULL AND status != 'blocked'{open_filter}")
total_jobs = s_cur.fetchone()[0]
print(f"[*] Found {total_jobs:,} clean jobs to import into PostgreSQL.")

if total_jobs == 0:
    print("No jobs found to import. Exiting.")
    s_conn.close()
    sys.exit(0)

pg_conn = psycopg2.connect(database_url)
pg_cur = pg_conn.cursor()

BATCH_SIZE = 500
offset = 0
inserted_total = 0

insert_query = """
INSERT INTO jobs (
    id,
    job_fingerprint,
    company,
    title,
    location,
    url,
    ats_provider,
    workplace_type,
    raw_description,
    cleaned_description,
    structured_metadata,
    status,
    is_flagged
) VALUES %s
ON CONFLICT (job_fingerprint) DO UPDATE SET
    raw_description = COALESCE(EXCLUDED.raw_description, jobs.raw_description),
    cleaned_description = COALESCE(EXCLUDED.cleaned_description, jobs.cleaned_description),
    structured_metadata = CASE 
        WHEN EXCLUDED.structured_metadata != '{}'::jsonb THEN EXCLUDED.structured_metadata 
        ELSE jobs.structured_metadata 
    END,
    last_verified_at = CURRENT_TIMESTAMP;
"""

select_cols = "fingerprint, company, title, location, url, workplace, raw_description, structured_metadata"
if has_cleaned_desc:
    select_cols += ", cleaned_description"

while True:
    s_cur.execute(f"""
        SELECT {select_cols}
        FROM seeded_jobs
        WHERE raw_description IS NOT NULL AND status != 'blocked'{open_filter}
        LIMIT ? OFFSET ?
    """, (BATCH_SIZE, offset))
    
    rows = s_cur.fetchall()
    if not rows:
        break

    batch_tuples = []
    for r in rows:
        meta = {}
        if r["structured_metadata"]:
            try:
                meta = json.loads(r["structured_metadata"])
                if not isinstance(meta, dict):
                    meta = {}
            except Exception:
                meta = {}

        wp = (r["workplace"] or "onsite").lower()
        if wp not in ("remote", "hybrid", "onsite"):
            wp = "onsite"

        cleaned_desc = r["cleaned_description"] if has_cleaned_desc else None

        batch_tuples.append((
            str(uuid.uuid4()),
            r["fingerprint"],
            r["company"][:512],
            r["title"][:512],
            (r["location"] or "")[:512] or None,
            r["url"][:2048],
            detect_ats_provider(r["url"]),
            wp,
            r["raw_description"],
            cleaned_desc,
            json.dumps(meta),
            "active",
            False
        ))

    execute_values(
        pg_cur,
        insert_query,
        batch_tuples,
        template="(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)"
    )
    pg_conn.commit()

    inserted_total += len(batch_tuples)
    offset += BATCH_SIZE
    pct = (inserted_total / total_jobs) * 100
    print(f"[*] Imported {inserted_total:,} / {total_jobs:,} jobs ({pct:.1f}%)...")

s_conn.close()
pg_cur.close()
pg_conn.close()
print(f"[✓] Successfully migrated {inserted_total:,} jobs into PostgreSQL jobs table!")
