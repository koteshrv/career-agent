"""
Boards whose latest crawl came back incomplete, read-only.

    python -m scripts.coverage_report [--db PATH] [--all] [--min-pct 95]

From crawl_runs (written by every discovery run): per company, the most recent
run's fetched vs the source's own reported total, the slices it took, and the
provider. Lists the companies below --min-pct of their reported total or flagged
truncated by the provider (--all lists every company with a reported total).
"""
import argparse
import os
import sqlite3
import sys

LATEST = """
SELECT c.company, c.provider, c.fetched, c.reported, c.truncated, c.slices, c.seconds, c.run_at
FROM crawl_runs c
JOIN (SELECT company, MAX(id) AS id FROM crawl_runs GROUP BY company) l ON l.id = c.id
"""


def rows(db_path):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        return con.execute(LATEST).fetchall()
    finally:
        con.close()


def incomplete(records, min_pct=95.0, show_all=False):
    out = []
    for company, provider, fetched, reported, truncated, slices, seconds, run_at in records:
        pct = 100.0 * fetched / reported if reported else None
        bad = bool(truncated) or (pct is not None and pct < min_pct)
        if bad or (show_all and reported):
            out.append((company, provider or "-", fetched, reported, pct, bool(truncated), slices, seconds, run_at))
    # Largest absolute shortfall first.
    out.sort(key=lambda r: -((r[3] or r[2]) - r[2]))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    ap.add_argument("--db", default=os.environ.get("DATABASE_PATH", ".data/seeder.db"))
    ap.add_argument("--min-pct", type=float, default=95.0)
    ap.add_argument("--all", action="store_true", help="every company with a reported total, not only the incomplete")
    a = ap.parse_args(argv)
    try:
        listed = incomplete(rows(a.db), a.min_pct, a.all)
    except sqlite3.OperationalError as e:
        print(f"{a.db}: {e} (no crawl_runs yet: run a discovery first)", file=sys.stderr)
        return 1
    print(f"{'company':<34} {'provider':<16} {'fetched':>8} {'reported':>9} {'pct':>6} {'trunc':>5} {'slices':>6}  last run")
    for company, provider, fetched, reported, pct, trunc, slices, seconds, run_at in listed:
        print(f"{company[:34]:<34} {provider[:16]:<16} {fetched:>8} {reported if reported is not None else '?':>9} "
              f"{f'{pct:.0f}%' if pct is not None else '-':>6} {'yes' if trunc else '':>5} {slices or '':>6}  {run_at}")
    print(f"{len(listed)} companies" + ("" if a.all else f" below {a.min_pct:.0f}% of their reported total or truncated"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
