"""
database/pg.py — writes the seeder's results into the production Postgres
`jobs` table (career-agent-api's schema). Used by the enricher container only:
it is on the API's Docker network, while the seeder container sits behind the
VPN and cannot reach Postgres.

Three kinds of write, each one transaction per batch:
  * upsert   — enriched, open jobs (new rows get a UUID; an existing row keeps
               its id, so job links stay stable). A row identical to what is
               stored is not rewritten, only verified.
  * expire   — jobs the seeder saw disappear from their board
  * verified — open jobs seen on their board again (refreshes last_verified_at)

Requires DATABASE_URL, e.g.
  postgresql://seeder_writer:<password>@postgres:5432/careeragent
"""
import hashlib
import json
import os
from datetime import datetime
from typing import Dict, List, Optional
from urllib.parse import urlparse

from database.db import plausible_posted_at
from fetcher.jd_markdown import apply_format_hints, repair

MAX_TEXT = 60_000  # jobs.raw_description / cleaned_description are documented as <= 64 KB
MAX_SHORT = 512
VALID_WORKPLACE = {"remote", "hybrid", "onsite"}

# Empty metadata never wipes; v2 replaces v1; an older schema_version never replaces a newer one.
_META = """CASE WHEN EXCLUDED.structured_metadata = '{}'::jsonb THEN jobs.structured_metadata
         WHEN COALESCE((jobs.structured_metadata->>'schema_version')::int, 0)
            > COALESCE((EXCLUDED.structured_metadata->>'schema_version')::int, 0) THEN jobs.structured_metadata
         ELSE EXCLUDED.structured_metadata END"""

_UPSERT = """
INSERT INTO jobs (
    id, job_fingerprint, company, title, location, url, ats_provider,
    workplace_type, country_code, status, raw_description, cleaned_description,
    content_hash, structured_metadata, posted_at, last_verified_at, group_id
) VALUES (
    gen_random_uuid(), %(fingerprint)s, %(company)s, %(title)s, %(location)s, %(url)s, %(ats_provider)s,
    %(workplace_type)s, %(country_code)s, 'active', %(raw_description)s, %(cleaned_description)s,
    %(content_hash)s, %(structured_metadata)s::jsonb, %(posted_at)s::timestamptz, now(), %(group_id)s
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
    structured_metadata = {META},
    posted_at           = LEAST(jobs.posted_at, EXCLUDED.posted_at),
    -- One listing per job posted in many places (database/groups.py); a row sent without one keeps its group.
    group_id            = COALESCE(EXCLUDED.group_id, jobs.group_id),
    last_verified_at    = now()
-- Only a real change writes the row: on the API's jobs table every UPDATE fires
-- jobs_before_write() and writes a new row version. The tuple mirrors the SET list;
-- raw_description is left out, content_hash is its SHA-256. last_verified_at of a
-- row this skips is refreshed by _VERIFIED, run over the whole batch afterwards.
WHERE (jobs.company, jobs.title, jobs.location, jobs.url, jobs.ats_provider, jobs.workplace_type,
       jobs.country_code, jobs.status, jobs.cleaned_description, jobs.content_hash,
       jobs.structured_metadata, jobs.posted_at, jobs.group_id)
      IS DISTINCT FROM
      (EXCLUDED.company, EXCLUDED.title, EXCLUDED.location, EXCLUDED.url,
       COALESCE(EXCLUDED.ats_provider, jobs.ats_provider), EXCLUDED.workplace_type,
       COALESCE(EXCLUDED.country_code, jobs.country_code), 'active',
       COALESCE(EXCLUDED.cleaned_description, jobs.cleaned_description),
       COALESCE(EXCLUDED.content_hash, jobs.content_hash),
       {META},
       LEAST(jobs.posted_at, EXCLUDED.posted_at),
       COALESCE(EXCLUDED.group_id, jobs.group_id))
""".replace("{META}", _META)

# What an existing row holds of everything _UPSERT would set (md5 stands in for the summary).
_EXISTING = """
SELECT job_fingerprint, status, company, title, location, url, ats_provider, workplace_type,
       country_code, md5(cleaned_description), content_hash, structured_metadata, posted_at, group_id
FROM jobs WHERE job_fingerprint = ANY(%s)
"""

_EXPIRE = "UPDATE jobs SET status = 'expired' WHERE job_fingerprint = ANY(%s) AND status = 'active'"
# At most one refresh per 12 hours: each one writes a new row version.
_VERIFIED = (
    "UPDATE jobs SET last_verified_at = now() WHERE job_fingerprint = ANY(%s) AND status = 'active'"
    " AND COALESCE(last_verified_at, '-infinity') < now() - interval '12 hours'"
)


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
    meta = dict(row.get("structured_metadata") or {})
    hints = meta.pop("format_hints", None) or row.get("format_hints")  # seeder-local: never pushed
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
        # Always the fetched text rendered as Markdown (deterministic, never model-written),
        # so a re-pull overwrites whatever an earlier run stored.
        "cleaned_description": _clean(apply_format_hints(repair(raw), hints) if raw else row.get("cleaned_description"), MAX_TEXT),
        "content_hash": hashlib.sha256(raw.encode("utf-8")).hexdigest() if raw else None,
        "structured_metadata": json.dumps(meta).replace("\\u0000", ""),
        # The posting's own date when plausible; LEAST() in the upsert keeps the earliest.
        "posted_at": plausible_posted_at(row.get("date_posted")),
        "group_id": row.get("group_id"),
    }


def _is_noop(p: Dict, existing) -> bool:
    """True when _UPSERT would leave the existing row exactly as it is."""
    status, company, title, location, url, ats, workplace, cc, cleaned_md5, chash, meta, posted, group = existing
    kept = lambda new, old: new is None or new == old  # COALESCE(EXCLUDED.x, jobs.x)
    cleaned = p["cleaned_description"]
    new_meta = json.loads(p["structured_metadata"])
    return (
        status == "active"
        and (company, title, location, url, workplace) == (p["company"], p["title"], p["location"], p["url"], p["workplace_type"])
        and kept(p["ats_provider"], ats) and kept(p["country_code"], cc) and kept(p["content_hash"], chash)
        and kept(p["group_id"], group)
        and kept(cleaned and hashlib.md5(cleaned.encode("utf-8")).hexdigest(), cleaned_md5)
        and (not new_meta or new_meta == meta
             or int((meta or {}).get("schema_version") or 0) > int(new_meta.get("schema_version") or 0))
        and (p["posted_at"] is None or (posted is not None and posted <= datetime.fromisoformat(p["posted_at"])))
    )


def upsert_jobs(conn, rows: List[Dict]) -> int:
    """Writes the rows that are new or changed; the rest only get the verify refresh.
    Returns how many rows were sent to _UPSERT."""
    params = [to_params(r) for r in rows]
    fps = [p["fingerprint"] for p in params]
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute(_EXISTING, (fps,))
            existing = {r[0]: r[1:] for r in cur.fetchall()}
            changed = [p for p in params if p["fingerprint"] not in existing or not _is_noop(p, existing[p["fingerprint"]])]
            if changed:
                cur.executemany(_UPSERT, changed)
            # Rows just upserted carry last_verified_at = now() and are skipped by the 12-hour rule.
            cur.execute(_VERIFIED, (fps,))
    return len(changed)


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
