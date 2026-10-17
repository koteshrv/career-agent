"""
Per-provider / per-host JD quality report (markdown), read-only.

    python -m scripts.jd_report [--db PATH] [--since 7d|24h|all] [--top 40] [--assess]

Rows are seeded_jobs touched (updated_at) inside the window. Per provider + host:
rows, tier mix (inline / detail / jsonld / http / browser from job_raw, inferred
for evergreen copies, '-' for rows fetched before job_raw existed), quality pass
rate (rows holding a JD / rows not closed), top failure reasons (fetch_error, or
the status), median fetch latency (job_raw.latency_ms) and browser render count.
--assess re-judges the stored text with jd_quality.assess (slow: ~2-3 ms a row),
so legacy junk such as escaped_html shows up as a failure too.
"""
import argparse
import os
import re
import sqlite3
import statistics
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from fetcher.jd_quality import assess  # noqa: E402

HAS_JD = ("fetched", "enriched")


def parse_since(value):
    """'7d' / '24h' / '90m' -> cutoff datetime (UTC), 'all' -> None."""
    if not value or value == "all":
        return None
    m = re.fullmatch(r"(\d+)([dhm])", value.strip())
    if not m:
        raise ValueError(f"--since wants e.g. 7d, 24h or all, not {value!r}")
    n, unit = int(m.group(1)), m.group(2)
    return datetime.now(timezone.utc) - timedelta(**{{"d": "days", "h": "hours", "m": "minutes"}[unit]: n})


def classify(row, judge=False):
    """-> ('pass' | 'closed' | 'fail', reason)."""
    status = row.get("status") or ""
    if status == "expired" or row.get("closed_at"):
        return "closed", None
    if status in HAS_JD and row.get("has_text"):
        if judge:
            q = assess(row.get("raw_description") or "", row.get("title") or "", row.get("company") or "")
            if not q["ok"]:
                return "fail", f"stored:{q['reason']}"
        return "pass", None
    return "fail", row.get("fetch_error") or status or "unknown"


def aggregate(rows, judge=False):
    groups = defaultdict(lambda: {"rows": 0, "tiers": Counter(), "pass": 0, "closed": 0,
                                  "reasons": Counter(), "latency": [], "renders": 0})
    for r in rows:
        g = groups[(r.get("provider") or "-", urlparse(r.get("url") or "").netloc.lower() or "-")]
        g["rows"] += 1
        tier = r.get("tier") or ("inferred" if r.get("inferred_from") else "-")
        g["tiers"][tier] += 1
        g["renders"] += tier == "browser"
        if r.get("latency_ms") is not None:
            g["latency"].append(r["latency_ms"])
        kind, reason = classify(r, judge)
        if kind == "pass":
            g["pass"] += 1
        elif kind == "closed":
            g["closed"] += 1
        else:
            g["reasons"][reason] += 1
    return dict(groups)


def render(groups, top=40):
    lines = ["| provider | host | rows | tiers | pass | top failures | p50 ms | renders |",
             "|---|---|---:|---|---:|---|---:|---:|"]
    ordered = sorted(groups.items(), key=lambda kv: -kv[1]["rows"])
    for (prov, host), g in ordered[:top]:
        open_rows = g["rows"] - g["closed"]
        rate = f"{100 * g['pass'] / open_rows:.0f}%" if open_rows else "-"
        tiers = " ".join(f"{t}:{n}" for t, n in g["tiers"].most_common())
        fails = ", ".join(f"{r} {n}" for r, n in g["reasons"].most_common(3)) or "-"
        p50 = f"{statistics.median(g['latency']):.0f}" if g["latency"] else "-"
        lines.append(f"| {prov} | {host} | {g['rows']} | {tiers} | {rate} | {fails} | {p50} | {g['renders']} |")
    tot = {k: sum(g[k] for g in groups.values()) for k in ("rows", "pass", "closed", "renders")}
    open_rows = tot["rows"] - tot["closed"]
    lines.append("")
    lines.append(f"{len(groups)} provider/host groups ({min(top, len(groups))} shown), {tot['rows']} rows, "
                 f"pass {100 * tot['pass'] / open_rows:.1f}% of {open_rows} open, {tot['closed']} closed, "
                 f"{tot['renders']} browser renders." if open_rows else f"{tot['rows']} rows, none open.")
    return "\n".join(lines)


def load_rows(con, since=None, judge=False):
    cols = {r[1] for r in con.execute("PRAGMA table_info(seeded_jobs)")}
    has_raw = con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_raw'").fetchone()
    col = lambda c: f"s.{c}" if c in cols else "NULL"  # older DBs lack the newer columns
    select = [f"{col('ats_provider')} AS provider", "s.url", "s.status", f"{col('closed_at')} AS closed_at",
              f"{col('fetch_error')} AS fetch_error", f"{col('inferred_from')} AS inferred_from",
              "s.raw_description IS NOT NULL AND s.raw_description != '' AS has_text",
              "r.tier" if has_raw else "NULL AS tier", "r.latency_ms" if has_raw else "NULL AS latency_ms"]
    if judge:
        select += ["s.raw_description", "s.title", "s.company"]
    sql = (f"SELECT {', '.join(select)} FROM seeded_jobs s "
           + ("LEFT JOIN job_raw r ON r.job_id = s.id " if has_raw else ""))
    params = []
    if since:
        sql += "WHERE s.updated_at >= ?"
        params.append(since.strftime("%Y-%m-%d %H:%M:%S"))
    con.row_factory = sqlite3.Row
    for r in con.execute(sql, params):
        yield dict(r)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", default=os.environ.get("DATABASE_PATH", ".data/seeder.db"))
    ap.add_argument("--since", default="7d")
    ap.add_argument("--top", type=int, default=40)
    ap.add_argument("--assess", action="store_true", help="re-judge the stored text (slow)")
    a = ap.parse_args(argv)
    if not os.path.exists(a.db):
        sys.exit(f"no such database: {a.db}")
    con = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    try:
        groups = aggregate(load_rows(con, parse_since(a.since), a.assess), judge=a.assess)
    finally:
        con.close()
    print(f"# JD quality report ({a.db}, since {a.since})\n")
    print(render(groups, a.top) if groups else "No rows in the window.")


if __name__ == "__main__":
    main()
