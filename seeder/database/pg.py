"""
database/pg.py — writes the seeder's results into the production Postgres
`jobs` table (career-agent-api's schema). Used by the enricher container only:
it is on the API's Docker network, while the seeder container sits behind the
VPN and cannot reach Postgres.

Three kinds of write, each one transaction per batch:
  * upsert   — enriched, open jobs (new rows get a UUID; an existing row keeps
               its id, so job links stay stable)
  * expire   — jobs the seeder saw disappear from their board
  * verified — open jobs seen on their board again (refreshes last_verified_at)

Requires DATABASE_URL, e.g.
  postgresql://seeder_writer:<password>@postgres:5432/careeragent
"""
import hashlib
import json
import os
from typing import Dict, List, Optional
from urllib.parse import urlparse

from database.db import plausible_posted_at

MAX_TEXT = 60_000  # jobs.raw_description / cleaned_description are documented as <= 64 KB
MAX_SHORT = 512
VALID_WORKPLACE = {"remote", "hybrid", "onsite"}

_UPSERT = """
INSERT INTO jobs (
    id, job_fingerprint, company, title, location, url, ats_provider,
    workplace_type, country_code, status, raw_description, cleaned_description,
    content_hash, structured_metadata, posted_at, last_verified_at
) VALUES (
    gen_random_uuid(), %(fingerprint)s, %(company)s, %(title)s, %(location)s, %(url)s, %(ats_provider)s,
    %(workplace_type)s, %(country_code)s, 'active', %(raw_description)s, %(cleaned_description)s,
    %(content_hash)s, %(structured_metadata)s::jsonb, %(posted_at)s::timestamptz, now()
)
ON CONFLICT (job_fingerprint) DO UPDATE SET
    company             = EXCLUDED.company,
    title               = EXCLUDED.title,
    location            = EXCLUDED.location,
    url                 = EXCLUDED.url,
    ats_provider        = COALESCE(EXCLUDED.ats_provider, jobs.ats_provider),
    workplace_type      = EXCLUDED.workplace_type,
    country_code        = COALESCE(EXCLUDED.country_code, jobs.country_code),
    status              = 'active',
    raw_description     = COALESCE(EXCLUDED.raw_description, jobs.raw_description),
    cleaned_description = COALESCE(EXCLUDED.cleaned_description, jobs.cleaned_description),
    content_hash        = COALESCE(EXCLUDED.content_hash, jobs.content_hash),
    structured_metadata = CASE WHEN EXCLUDED.structured_metadata <> '{}'::jsonb
                               THEN EXCLUDED.structured_metadata ELSE jobs.structured_metadata END,
    posted_at           = LEAST(jobs.posted_at, EXCLUDED.posted_at),
    last_verified_at    = now()
"""

_EXPIRE = "UPDATE jobs SET status = 'expired' WHERE job_fingerprint = ANY(%s) AND status = 'active'"
_VERIFIED = "UPDATE jobs SET last_verified_at = now() WHERE job_fingerprint = ANY(%s) AND status = 'active'"


def is_configured() -> bool:
    return bool(os.environ.get("DATABASE_URL"))


def connect(dsn: Optional[str] = None):
    import psycopg  # imported here so the seeder image runs without it configured

    # autocommit: each `with conn.transaction()` block below is then its own real transaction
    return psycopg.connect(dsn or os.environ["DATABASE_URL"], connect_timeout=15, autocommit=True)


def _clean(value, limit: int) -> Optional[str]:
    """Postgres text cannot hold NUL bytes; also bound the length."""
    if value is None:
        return None
    s = str(value).replace("\x00", "")
    return s[:limit] if s else None


def detect_ats_provider(url: str) -> str:
    host = (urlparse(url or "").hostname or "").lower()
    for needle, name in (
        ("greenhouse.io", "greenhouse"), ("lever.co", "lever"), ("myworkdayjobs.com", "workday"),
        ("smartrecruiters.com", "smartrecruiters"), ("ashbyhq.com", "ashby"), ("oraclecloud.com", "oraclecloud"),
        ("icims.com", "icims"), ("darwinbox.in", "darwinbox"), ("ripplehire.com", "ripplehire"),
        ("successfactors", "successfactors"), ("workable.com", "workable"), ("keka.com", "keka"),
    ):
        if needle in host:
            return name
    return "custom"


def to_params(row: Dict) -> Dict:
    """Maps one seeder row (database.db._row_for_sync) to the jobs-table insert parameters."""
    meta = row.get("structured_metadata") or {}
    # database.db.normalize_workplace has already vetted row["workplace"]; the AI's
    # raw remote_policy ("unknown", "no", "field", "not specified", ...) never
    # reaches this column, so nothing is coerced to "onsite" behind our backs.
    workplace = str(row.get("workplace") or "onsite").lower()
    if workplace not in VALID_WORKPLACE:
        workplace = "onsite"
    raw = _clean(row.get("raw_description"), MAX_TEXT)
    cc = (row.get("country_code") or "").strip().upper()
    return {
        "fingerprint": row["fingerprint"],
        "company": _clean(row["company"], MAX_SHORT) or "Unknown",
        "title": _clean(row["title"], MAX_SHORT) or "Untitled",
        "location": _clean(row.get("location"), MAX_SHORT),
        "url": _clean(row["url"], 2048),
        "ats_provider": _clean(row.get("ats_provider") or detect_ats_provider(row["url"]), 32),
        "workplace_type": workplace,
        "country_code": cc if len(cc) == 2 and cc.isalpha() else None,
        "raw_description": raw,
        "cleaned_description": _clean(row.get("cleaned_description"), MAX_TEXT),
        "content_hash": hashlib.sha256(raw.encode("utf-8")).hexdigest() if raw else None,
        "structured_metadata": json.dumps(meta).replace("\\u0000", ""),
        # The posting's own date when plausible; LEAST() in the upsert keeps the earliest.
        "posted_at": plausible_posted_at(row.get("date_posted")),
    }


def upsert_jobs(conn, rows: List[Dict]) -> None:
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(_UPSERT, [to_params(r) for r in rows])


def expire_jobs(conn, fingerprints: List[str]) -> int:
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute(_EXPIRE, (fingerprints,))
            return cur.rowcount


def mark_verified(conn, fingerprints: List[str]) -> int:
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute(_VERIFIED, (fingerprints,))
            return cur.rowcount
