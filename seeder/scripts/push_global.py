#!/usr/bin/env python3
"""Loads the old worldwide pull (/mnt/wd-4tb/claude/global/results/w*.jsonl) into the jobs table as NEW rows only.
    push_global.py                 dry run: counts by country/provider/flags, writes a 40-row audit sample, touches nothing
    push_global.py --apply         upserts the rows in batches (needs DATABASE_URL)
A row is loaded when it has usable text (quality ok), final == keep, was fetched within --max-age-days, and its fingerprint is not
in the jobs table yet (existing rows, India or fresh, are never overwritten). Newest fetch wins when a fingerprint repeats.
Groups are assigned per 5,000-row chunk (as freshness.prepare_new); a later full finalize re-groups across the whole table."""
import argparse, collections, glob, json, os, sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent)); sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import freshness as fz  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--apply", action="store_true")
ap.add_argument("--src", default=os.environ.get("GLOBAL_OLD", "/mnt/wd-4tb/claude/global") + "/results")
ap.add_argument("--max-age-days", type=int, default=45)
ap.add_argument("--run-dir", help="a worldwide chunk (fresh/<day>-g<n>): load its results instead of the old pull's files; also appends every settled fingerprint to ~/careeragent-data/global-done.tsv")
ap.add_argument("--queue", help="append every loaded row (with its text) here, for scripts/enrich_new.py (rules-only metadata until then)")
ap.add_argument("--limit", type=int, default=0, help="stop after N usable rows (testing)")
a = ap.parse_args()
cutoff = datetime.now(timezone.utc).timestamp() - a.max_age_days * 86400
names = fz.read_json(fz.ADDITIONS / "company_names.json", {})
staffing = set(fz.read_json(fz.ADDITIONS / "staffing_companies.json", []))
conn = pg = None
if a.apply or os.environ.get("DATABASE_URL"):
    from database import pg
    conn = pg.connect()

def existing(fps):
    if conn is None:
        return set()
    with conn.cursor() as cur:
        cur.execute("SELECT job_fingerprint FROM jobs WHERE job_fingerprint = ANY(%s)", (fps,))
        return {r[0] for r in cur}

def slim(r):
    """Queue row for enrich_new: markdown duplicates text, and the raw payload (47 KB on average) is only read for its JobPosting."""
    from extractor.site_facts import jobposting
    r = {k: v for k, v in r.items() if not (k == "markdown" and r.get("text"))}
    try:
        jp = jobposting(r.get("payload")) if r.get("payload") else None
    except Exception:
        jp = None
    if jp:
        r["payload"] = {k: v for k, v in jp.items() if k != "description"}
    else:
        r.pop("payload", None)
    return r

stats = collections.Counter(); by_cc = collections.Counter(); by_prov = collections.Counter(); hidden = collections.Counter()
sample = []; chunk = []; seen = set()

def flush():
    global chunk
    if not chunk:
        return
    have = existing([r["fingerprint"] for r in chunk])
    fresh = [r for r in chunk if r["fingerprint"] not in have]
    stats["already_in_db"] += len(chunk) - len(fresh)
    keep, _ = fz.prepare_new({r["fingerprint"]: r for r in fresh}, names, staffing)
    rows = []
    for r in keep:
        row = fz.to_row(r)
        rows.append(row)
        by_cc[row.get("country_code") or "?"] += 1; by_prov[r.get("provider")] += 1
        hidden[(r.get("flags") or {}).get("hidden") and "hidden" or "visible"] += 1
        if len(sample) < 40 and stats["rows"] % 997 == 0:
            sample.append({k: row.get(k) for k in ("company", "title", "location", "country_code", "url")})
        stats["rows"] += 1
    if a.apply:
        for i in range(0, len(rows), 500):
            pg.upsert_jobs(conn, rows[i:i + 500])
        if a.queue and keep:
            with open(a.queue, "a", encoding="utf-8") as q:
                q.writelines(json.dumps(slim(r), ensure_ascii=False, default=str) + "\n" for r in keep)
    chunk = []
    print(json.dumps(dict(stats)), flush=True)

def source():
    if a.run_dir:
        yield from fz.read_day(Path(a.run_dir))[2].values()
        return
    for f in sorted(glob.glob(f"{a.src}/w[12]-*.jsonl")):
        yield from fz.stream(f)

settled = []
for r in source():
    stats["read"] += 1
    if str(r.get("status", "")).split(":")[0] not in fz.RETRY_STATUS:
        settled.append(r["fingerprint"])  # done for good, whether or not it had text: a later chunk must not fetch it again
    if r.get("final") != "keep" or not r.get("markdown") or (r.get("quality") or "ok") != "ok":
        stats["unusable"] += 1; continue
    try:
        t = datetime.strptime(r["fetched_at"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()
    except Exception:
        t = 0
    if t < cutoff:
        stats["too_old"] += 1; continue
    if r["fingerprint"] in seen:
        stats["duplicate"] += 1; continue
    seen.add(r["fingerprint"]); chunk.append(r)
    if len(chunk) >= 5000:
        flush()
    if a.limit and stats["rows"] >= a.limit:
        break
flush()
print("SUMMARY", json.dumps({"stats": dict(stats), "country": by_cc.most_common(15), "provider": by_prov.most_common(10), "hidden": dict(hidden)}))
Path(os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "global-load-sample.json")).write_text(json.dumps(sample, indent=1))
if a.apply and a.run_dir:
    rd = Path(a.run_dir) / "results"  # keep only what the per-host memory needs; the text now lives in the database
    with open(rd / "outcomes.jsonl", "a") as f:
        for r in fz.read_day(Path(a.run_dir))[2].values():
            f.write(json.dumps({"url": r.get("url"), "status": r.get("status"), "markdown": bool(r.get("markdown")), "fetched_at": r.get("fetched_at")}) + "\n")
    for g in rd.glob("*new*.jsonl"):
        g.unlink()
    with open(os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "global-done.tsv"), "a") as f:
        f.writelines(fp + "\n" for fp in settled)
print("dry run: nothing written" if not a.apply else "applied")
