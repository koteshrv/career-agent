"""
Requeue the rows listed by scripts/export_bad_jds.py so the next `runner.py --refetch`
pulls them again.

    python scripts/requeue_bad_jds.py --db seeder.db --from bad_jds.json [--company X ...] [--reason R ...]
    ... --apply        (without it this is a dry run that only prints counts)

Per reason:
  closed_posting   status 'expired', closed_at = now (the closure is then synced to Postgres)
  empty_metadata   status 'fetched', pushed_at NULL (text is fine; only re-enrich)
  escaped_html     the text is complete, just entity-escaped markup: decoded in place
                   (status and metadata kept, pushed_at NULL so the clean text is re-pushed);
                   refetched like the rest only if the decoded text fails the quality check
  anything else    (placeholder, too_short, escaped_html, never_fetched, redirected, ...)
                   status 'discovered', fetch_attempts 0, fetch_error = reason,
                   structured_metadata/cleaned_description cleared, pushed_at NULL.
                   raw_description is kept until a better fetch replaces it.
A row is only touched while its status is still the one recorded in the export.
"""
import argparse
import json
import os
import sqlite3
import sys
from collections import Counter
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from fetcher.jd_fetcher import html_fragment_to_text  # noqa: E402
from fetcher.jd_quality import assess  # noqa: E402

CLOSED_REASONS = {"closed_posting"}

SQL_CLOSED = ("UPDATE seeded_jobs SET status = 'expired', closed_at = COALESCE(closed_at, :now), fetch_error = :reason, "
              "updated_at = :now WHERE fingerprint = :fp AND status = :status")
SQL_REENRICH = ("UPDATE seeded_jobs SET status = 'fetched', structured_metadata = NULL, pushed_at = NULL, "
                "enrich_attempts = 0, updated_at = :now "
                "WHERE fingerprint = :fp AND status = :status")
SQL_DECODE = ("UPDATE seeded_jobs SET raw_description = :text, pushed_at = NULL, updated_at = :now "
              "WHERE fingerprint = :fp AND status = :status")
SQL_REFETCH = ("UPDATE seeded_jobs SET status = 'discovered', fetch_attempts = 0, enrich_attempts = 0, "
               "fetch_error = :reason, structured_metadata = NULL, cleaned_description = NULL, pushed_at = NULL, "
               "updated_at = :now WHERE fingerprint = :fp AND status = :status")


def ensure_columns(con):
    for ddl in ("ALTER TABLE seeded_jobs ADD COLUMN fetch_error VARCHAR(64)",
                "ALTER TABLE seeded_jobs ADD COLUMN fetch_attempts INTEGER DEFAULT 0",
                "ALTER TABLE seeded_jobs ADD COLUMN enrich_attempts INTEGER DEFAULT 0"):
        try:
            con.execute(ddl)
        except sqlite3.OperationalError as e:
            if "duplicate column" not in str(e):
                raise


def select_jobs(report, companies=None, reasons=None):
    want_co = {c.lower() for c in companies or []}
    want_r = set(reasons or [])
    for c in report["companies"]:
        if want_co and c["company"].lower() not in want_co:
            continue
        for j in c["jobs"]:
            if not want_r or j["reason"] in want_r:
                yield j


def sql_for(reason):
    if reason in CLOSED_REASONS:
        return SQL_CLOSED
    if reason == "empty_metadata":
        return SQL_REENRICH
    return SQL_REFETCH


def requeue(con, jobs, apply=False):
    """Returns Counter of reason -> rows (that would be) changed."""
    if apply:
        ensure_columns(con)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")
    done = Counter()
    for j in jobs:
        params = {"fp": j["fingerprint"], "status": j["status"], "reason": j["reason"][:64], "now": now}
        sql = sql_for(j["reason"])
        if j["reason"] == "escaped_html":
            row = con.execute("SELECT raw_description FROM seeded_jobs WHERE fingerprint = :fp", params).fetchone()
            params["text"] = html_fragment_to_text(row[0]) if row and row[0] else ""
            if params["text"] and assess(params["text"])["ok"]:
                sql = SQL_DECODE
        if apply:
            done[j["reason"]] += con.execute(sql, params).rowcount
        else:
            done[j["reason"]] += con.execute(
                "SELECT COUNT(*) FROM seeded_jobs WHERE fingerprint = :fp AND status = :status", params).fetchone()[0]
    if apply:
        con.commit()
    return done


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", required=True)
    ap.add_argument("--from", dest="src", required=True, help="bad_jds.json from export_bad_jds.py")
    ap.add_argument("--company", action="append", help="repeatable; case-insensitive")
    ap.add_argument("--reason", action="append", help="repeatable")
    ap.add_argument("--dry-run", action="store_true", help="the default; print counts only")
    ap.add_argument("--apply", action="store_true", help="write the changes")
    a = ap.parse_args()
    with open(a.src) as f:
        report = json.load(f)
    con = sqlite3.connect(a.db)
    apply = a.apply and not a.dry_run
    done = requeue(con, select_jobs(report, a.company, a.reason), apply=apply)
    con.close()
    print(("Requeued" if apply else "Dry run, would requeue") + f" {sum(done.values())} rows:")
    for reason, n in done.most_common():
        print(f"  {reason:16} {n}")
    if not apply:
        print("Pass --apply to write.")


if __name__ == "__main__":
    main()
