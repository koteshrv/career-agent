"""
Per-provider / per-host JD quality report (markdown), read-only.

    python -m scripts.jd_report [--db PATH] [--since 7d|24h|all] [--top 40] [--assess] [--state PATH] [--no-alert]

Rows are seeded_jobs touched (updated_at) inside the window. Per provider + host:
rows, tier mix (inline / detail / jsonld / http / browser from job_raw, inferred
for evergreen copies, '-' for rows fetched before job_raw existed), quality pass
rate (rows holding a JD / rows not closed), top failure reasons (fetch_error, or
the status), median fetch latency (job_raw.latency_ms) and browser render count.
--assess re-judges the stored text with jd_quality.assess (slow: ~2-3 ms a row),
so legacy junk such as escaped_html shows up as a failure too.

Each run stores the per provider/host pass rates in --state (default
jd_report_state.json next to the DB) and flags a group whose pass rate fell more
than DROP_POINTS (15) points since the previous run (groups with at least
MIN_OPEN open rows in both); flagged groups are listed and sent like the canary's
alerts (scripts/alerts.py: Telegram and/or Discord, nothing when none dropped); exit 1 when one dropped.

Cron (not installed; daily after the canary):
    45 3 * * * cd /path/to/career-agent-seeder && set -a && . ./.env && set +a && python -m scripts.jd_report --since 24h >> .data/logs/jd_report.log 2>&1
"""
import json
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
from scripts import alerts  # noqa: E402

HAS_JD = ("fetched", "enriched")
DROP_POINTS = 15
MIN_OPEN = 20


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


def pass_rates(groups):
    """{"provider host": {"rate": pass % of open rows, "open": n}} for groups with open rows."""
    out = {}
    for (prov, host), g in groups.items():
        open_rows = g["rows"] - g["closed"]
        if open_rows:
            out[f"{prov} {host}"] = {"rate": round(100 * g["pass"] / open_rows, 1), "open": open_rows}
    return out


def pass_rate_drops(prev, cur, points=DROP_POINTS, min_open=MIN_OPEN):
    """{"provider host": (previous %, current %)} for groups whose pass rate fell more than `points`."""
    out = {}
    for k, c in cur.items():
        p = (prev or {}).get(k)
        if p and min(p["open"], c["open"]) >= min_open and p["rate"] - c["rate"] > points:
            out[k] = (p["rate"], c["rate"])
    return out


def render(groups, top=40, drops=None):
    drops = drops or {}
    lines = ["| provider | host | rows | tiers | pass | top failures | p50 ms | renders |",
             "|---|---|---:|---|---:|---|---:|---:|"]
    ordered = sorted(groups.items(), key=lambda kv: -kv[1]["rows"])
    for (prov, host), g in ordered[:top]:
        open_rows = g["rows"] - g["closed"]
        rate = f"{100 * g['pass'] / open_rows:.0f}%" if open_rows else "-"
        if f"{prov} {host}" in drops:
            rate += f" (was {drops[f'{prov} {host}'][0]:.0f}%)"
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
    if drops:
        lines += ["", f"Pass rate down more than {DROP_POINTS} points since the previous run:"]
        lines += [f"- {k}: {p:.0f}% -> {c:.0f}%" for k, (p, c) in sorted(drops.items())]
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
    ap.add_argument("--state", default=None, help="previous run's pass rates (default: jd_report_state.json next to --db)")
    ap.add_argument("--no-alert", action="store_true")
    a = ap.parse_args(argv)
    if not os.path.exists(a.db):
        sys.exit(f"no such database: {a.db}")
    con = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    try:
        groups = aggregate(load_rows(con, parse_since(a.since), a.assess), judge=a.assess)
    finally:
        con.close()
    state = a.state or os.path.join(os.path.dirname(os.path.abspath(a.db)), "jd_report_state.json")
    try:
        with open(state, encoding="utf-8") as f:
            prev = json.load(f)
    except (OSError, ValueError):
        prev = {}
    cur = pass_rates(groups)
    drops = pass_rate_drops(prev, cur)
    print(f"# JD quality report ({a.db}, since {a.since})\n")
    print(render(groups, a.top, drops) if groups else "No rows in the window.")
    if cur:
        with open(state, "w", encoding="utf-8") as f:
            json.dump(cur, f, indent=0, sort_keys=True)
    if drops and not a.no_alert:
        alerts.send(f"JD quality: pass rate down more than {DROP_POINTS} points since the previous report\n"
                    + "\n".join(f"{k}: {p:.0f}% -> {c:.0f}%" for k, (p, c) in sorted(drops.items())))
    return 1 if drops else 0


if __name__ == "__main__":
    sys.exit(main())
