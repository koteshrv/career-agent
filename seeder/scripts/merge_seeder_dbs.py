#!/usr/bin/env python3
"""
merge_seeder_dbs.py — merge several seeder SQLite files into one, recomputing
every fingerprint with the current rule (fetcher/fingerprint.py).

Used once when moving to the single-seeder schedule: the old setup ran three
seeders writing three files (data/, data1/, data2/) that overlap heavily, and
their fingerprints were computed with the old URL+title rule.

When the same job (same new fingerprint) appears more than once, the row kept
is the one that is enriched > fetched > expired, then has AI metadata, then the
longest description, then the most recently updated. The output is written so
that every enriched row is queued for the central store again (pushed_at NULL).

Usage (stop every seeder and the enricher first, so no file is mid-write):
  python3 scripts/merge_seeder_dbs.py --out merged.db data/seeder.db data1/seeder.db data2/seeder.db
"""
import argparse
import os
import sqlite3
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from database.db import init_db  # noqa: E402  (creates the current schema)
from database.geo import infer_country  # noqa: E402
from fetcher.fingerprint import compute_job_fingerprint  # noqa: E402

COLUMNS = (
    "company", "title", "url", "location", "country_code", "country", "workplace",
    "raw_description", "cleaned_description", "structured_metadata", "status",
    "created_at", "updated_at", "ats_provider",
)
STATUS_RANK = {"enriched": 3, "fetched": 2, "expired": 1}


def has_metadata(value) -> bool:
    return bool(value) and str(value).strip() not in ("", "{}", "null")


def score(row: dict) -> tuple:
    return (
        STATUS_RANK.get(row.get("status") or "", 0),
        1 if has_metadata(row.get("structured_metadata")) else 0,
        len(row.get("raw_description") or ""),
        str(row.get("updated_at") or ""),
    )


def read_rows(path: str):
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    present = {r["name"] for r in conn.execute("PRAGMA table_info(seeded_jobs)")}
    if not present:
        raise SystemExit(f"{path}: no seeded_jobs table")
    cols = [c for c in COLUMNS if c in present]
    for r in conn.execute(f"SELECT {', '.join(cols)} FROM seeded_jobs"):
        yield {c: r[c] for c in cols}
    conn.close()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="new SQLite file to create (must not exist)")
    ap.add_argument("sources", nargs="+", help="seeder.db files to merge")
    args = ap.parse_args()

    if os.path.exists(args.out):
        raise SystemExit(f"{args.out} already exists; refusing to overwrite")
    for src in args.sources:
        if not os.path.isfile(src) or os.path.getsize(src) == 0:
            raise SystemExit(f"{src}: not a non-empty file")

    best: dict = {}
    total = 0
    for src in args.sources:
        n = 0
        for row in read_rows(src):
            if not row.get("url"):
                continue
            fp = compute_job_fingerprint(row["url"])
            n += 1
            if fp not in best or score(row) > score(best[fp]):
                best[fp] = row
        total += n
        print(f"[*] {src}: {n:,} rows")

    init_db(args.out)  # schema only
    out = sqlite3.connect(args.out)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")
    insert_cols = ["fingerprint", *COLUMNS, "pushed_at", "missed_runs", "closed_at", "last_seen_at"]
    sql = f"INSERT INTO seeded_jobs ({', '.join(insert_cols)}) VALUES ({', '.join('?' * len(insert_cols))})"
    batch = []
    for fp, row in best.items():
        if not row.get("country_code") and row.get("location"):
            cc, country, _ = infer_country(row["location"])
            if cc:
                row["country_code"], row["country"] = cc, country
        seen = row.get("updated_at") or row.get("created_at") or now
        batch.append([fp, *(row.get(c) for c in COLUMNS[:-3]),
                      row.get("created_at") or now, row.get("updated_at") or now, row.get("ats_provider"),
                      None, 0, None, seen])
        if len(batch) >= 5000:
            out.executemany(sql, batch)
            batch = []
    if batch:
        out.executemany(sql, batch)
    out.commit()

    stats = dict(out.execute("SELECT status, count(*) FROM seeded_jobs GROUP BY status").fetchall())
    out.close()
    print(f"[✓] {total:,} rows in, {len(best):,} distinct jobs out -> {args.out}")
    print(f"    by status: {stats}  (enriched rows are queued for the central store)")


if __name__ == "__main__":
    main()
