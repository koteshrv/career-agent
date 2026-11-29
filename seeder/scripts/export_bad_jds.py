"""
Read-only audit: which stored descriptions are not usable job descriptions?

    python scripts/export_bad_jds.py --db final_seeder.db --out reports/bad_jds.json

Streams every fetched/enriched/discovered/failed row of seeded_jobs (expired rows are
skipped), runs fetcher.jd_quality.assess on raw_description and writes
{generated_at, db, totals: {rows, bad, by_reason, by_company}, companies: [...]}
with companies sorted by bad count. Extra reasons besides assess():
  never_fetched   status 'discovered' (no fetch has succeeded yet)
  fetch_failed    status 'failed' (gave up after repeated fetch errors)
  empty_metadata  status 'enriched', text is fine but structured_metadata is empty
The file is the input of scripts/requeue_bad_jds.py.
"""
import argparse
import json
import os
import sqlite3
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fetcher.jd_quality import assess  # noqa: E402

STATUSES = ("fetched", "enriched", "discovered", "failed")
EMPTY_META = (None, "", "{}", "null")


def classify(status, text, meta, title="", company=""):
    """(reason, chars) for one row; reason None means the row is fine."""
    if status == "discovered":
        return "never_fetched", len((text or "").strip())
    if status == "failed":
        return "fetch_failed", len((text or "").strip())
    q = assess(text or "", title, company)
    if not q["ok"]:
        return q["reason"], q["chars"]
    if status == "enriched" and (meta or "").strip() in EMPTY_META:
        return "empty_metadata", q["chars"]
    return None, q["chars"]


def scan(db_path):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    cur = con.execute(
        f"SELECT fingerprint, company, ats_provider, title, url, status, raw_description, structured_metadata "
        f"FROM seeded_jobs WHERE status IN ({','.join('?' * len(STATUSES))})",
        STATUSES,
    )
    rows = Counter()
    providers = defaultdict(Counter)
    reasons = defaultdict(Counter)
    jobs = defaultdict(list)
    while True:
        batch = cur.fetchmany(2000)
        if not batch:
            break
        for fp, company, provider, title, url, status, text, meta in batch:
            rows[company] += 1
            providers[company][provider or ""] += 1
            reason, chars = classify(status, text, meta, title or "", company or "")
            if reason:
                reasons[company][reason] += 1
                jobs[company].append({"fingerprint": fp, "url": url, "title": title, "status": status,
                                      "reason": reason, "chars": chars})
    con.close()

    companies = []
    for company, n in rows.items():
        bad = sum(reasons[company].values())
        companies.append({
            "company": company,
            "ats_provider": ",".join(p for p, _ in providers[company].most_common() if p) or None,
            "rows": n,
            "bad": bad,
            "bad_pct": round(100.0 * bad / n, 1),
            "reasons": dict(reasons[company].most_common()),
            "jobs": jobs[company],
        })
    companies.sort(key=lambda c: (-c["bad"], c["company"]))
    by_reason = Counter()
    for r in reasons.values():
        by_reason.update(r)
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "db": os.path.abspath(db_path),
        "totals": {
            "rows": sum(rows.values()),
            "bad": sum(by_reason.values()),
            "by_reason": dict(by_reason.most_common()),
            "by_company": {c["company"]: c["bad"] for c in companies if c["bad"]},
        },
        "companies": companies,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    report = scan(a.db)
    with open(a.out, "w") as f:
        json.dump(report, f, ensure_ascii=False)
    t = report["totals"]
    print(f"{t['bad']} of {t['rows']} rows flagged -> {a.out}")
    for reason, n in t["by_reason"].items():
        print(f"  {reason:16} {n}")


if __name__ == "__main__":
    main()
