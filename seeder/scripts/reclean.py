"""
Re-derive stored JDs with the current parsers, without refetching.

    python -m scripts.reclean [--db PATH] [--reason escaped_html] [--provider X] [--dry-run] [--limit N]

Source per row: its job_raw payload (fetcher.jd_fetcher.text_from_raw: the same
parse the fetch path runs), or, for older rows without one, the stored
raw_description itself. New text = clean_jd_text(source), judged by assess().

Improve-only: a row is written only when the new text passes assess() and the
stored text does not. Written column: raw_description, the scraped JD every
consumer reads (the enricher's quality gate, the push); cleaned_description is
the AI's own field and is left alone. pushed_at is cleared so the fixed text is
re-pushed; enrichment metadata is kept (same content, decoded). A 'discovered' or
'failed' row becomes 'fetched' (fetch_error / fetch_attempts cleared) and the move
is logged to job_status_events when that table exists. Closed / expired rows are skipped.

--reason R     only rows whose stored text currently fails with R (repeatable)
--provider P   only seeded_jobs.ats_provider = P (repeatable)
--limit N      read at most N rows (after the --provider / --reason prefilter)
--dry-run      read-only (the DB is opened mode=ro); print what would change
"""
import argparse
import os
import sqlite3
import sys
from collections import Counter
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from database.db import unpack_raw  # noqa: E402
from fetcher.jd_fetcher import clean_jd_text, text_from_raw  # noqa: E402
from fetcher.jd_quality import assess  # noqa: E402
from scripts.requeue_bad_jds import ensure_columns  # noqa: E402

# A row can only fail with this reason if its text contains the pattern: lets SQLite skip the rest.
_PREFILTER = {"escaped_html": "%&lt;%"}
CHUNK = 500


def _has_table(con, name):
    return con.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


def reclean(con, reasons=None, providers=None, limit=None, apply=False):
    """Returns a summary dict; writes only when apply=True."""
    reasons, providers = set(reasons or []), list(providers or [])
    has_raw = _has_table(con, "job_raw")
    has_events = _has_table(con, "job_status_events")
    if apply:
        ensure_columns(con)
    join = ("LEFT JOIN job_raw r ON r.job_id = s.id", "r.content_type, r.raw_blob") if has_raw else ("", "NULL, NULL")
    where = ["s.id > ?", "s.closed_at IS NULL", "COALESCE(s.status, '') != 'expired'"]
    params = []
    if providers:
        where.append(f"s.ats_provider IN ({','.join('?' * len(providers))})")
        params += providers
    if len(reasons) == 1 and next(iter(reasons)) in _PREFILTER:
        where.append("s.raw_description LIKE ?")
        params.append(_PREFILTER[next(iter(reasons))])
    sql = (f"SELECT s.id, s.title, s.company, s.status, s.raw_description, {join[1]} FROM seeded_jobs s {join[0]} "
           f"WHERE {' AND '.join(where)} ORDER BY s.id LIMIT ?")

    out = {"read": 0, "scanned": 0, "from_blob": 0, "fixed": Counter(), "moves": Counter(), "still_bad": Counter()}
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")
    after = 0
    while limit is None or out["read"] < limit:
        n = CHUNK if limit is None else min(CHUNK, limit - out["read"])
        rows = con.execute(sql, [after, *params, n]).fetchall()
        if not rows:
            break
        after = rows[-1][0]
        out["read"] += len(rows)
        updates, events = [], []
        for job_id, title, company, status, stored, ctype, blob in rows:
            old = assess(stored or "", title or "", company or "")
            if old["ok"] or (reasons and old["reason"] not in reasons):
                continue
            out["scanned"] += 1
            if blob:
                out["from_blob"] += 1
                new_text = text_from_raw(ctype, unpack_raw(blob), title or "", company or "")
            else:
                new_text = clean_jd_text(stored or "", title or "", company or "") or ""
            new = assess(new_text, title or "", company or "")
            if not new["ok"] or new_text == stored:
                out["still_bad"][new["reason"] or old["reason"]] += 1
                continue
            out["fixed"][old["reason"]] += 1
            to_status = "fetched" if status in ("discovered", "failed") else status
            if to_status != status:
                out["moves"][f"{status}->{to_status}"] += 1
                events.append((job_id, status, to_status, now))
            updates.append((new_text, to_status, now, job_id))
        if apply and updates:
            con.executemany(
                "UPDATE seeded_jobs SET raw_description = ?, status = ?, pushed_at = NULL, updated_at = ?, "
                "fetch_error = CASE WHEN status IN ('discovered', 'failed') THEN NULL ELSE fetch_error END, "
                "fetch_attempts = CASE WHEN status IN ('discovered', 'failed') THEN 0 ELSE fetch_attempts END "
                "WHERE id = ?", updates)
            if has_events and events:
                con.executemany("INSERT INTO job_status_events (job_id, from_status, to_status, at) "
                                "VALUES (?, ?, ?, ?)", events)
            con.commit()
    return out


def print_summary(out, apply):
    fixed = sum(out["fixed"].values())
    print(f"Read {out['read']} rows; {out['scanned']} fail the quality gate ({out['from_blob']} from job_raw payloads, "
          f"{out['scanned'] - out['from_blob']} from raw_description).")
    print(("Fixed" if apply else "Dry run, would fix") + f" {fixed} rows:")
    for reason, n in out["fixed"].most_common():
        print(f"  {reason:18} {n}")
    for move, n in out["moves"].most_common():
        print(f"  status {move:12} {n}")
    if out["still_bad"]:
        print("Still failing after re-clean: " + ", ".join(f"{r}={n}" for r, n in out["still_bad"].most_common(8)))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", default=os.environ.get("DATABASE_PATH", ".data/seeder.db"))
    ap.add_argument("--reason", action="append")
    ap.add_argument("--provider", action="append")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    if not os.path.exists(a.db):
        sys.exit(f"no such database: {a.db}")
    con = (sqlite3.connect(f"file:{a.db}?mode=ro", uri=True) if a.dry_run
           else sqlite3.connect(a.db, timeout=60))
    try:
        out = reclean(con, a.reason, a.provider, a.limit, apply=not a.dry_run)
    finally:
        con.close()
    print_summary(out, not a.dry_run)
    return out


if __name__ == "__main__":
    main()
