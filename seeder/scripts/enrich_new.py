#!/usr/bin/env python3
"""
enrich_new.py - Gemini enrichment of the jobs one freshness run inserted (fresh/<date>/enrichment_queue.jsonl).

    enrich_new.py --queue Q [--out enriched_new.jsonl] [--apply] [--limit N]

Queue line = the freshness result row (fingerprint, company, title, url, location, text, quality, provider,
group_id, gate_rule, flags, company_raw, listing, ...). Batches are packed as run_gemini_enrich.py does
(~180k tokens / 115 jobs per request). One representative per group_id is sent; the group's other queue rows
get its metadata with cities/location_country recomputed (as fanout_gemini.py). Resumable: fingerprints already
in --out are skipped. Failed jobs go to <out>.failed.jsonl. Without --apply only --out is written; with --apply
rows = freshness.to_row(r, ai_meta) go to pg.upsert_jobs (DATABASE_URL) in batches of 200.
Keys: ~/.config/careeragent/secrets/gemini-enrich.keys (or $GEMINI_ENRICH_KEYS), one per line, # comments ok.
Logs carry counts and timings only. Exit 1 when more than 20% of the queue failed.
"""
import argparse
import asyncio
import copy
import json
import logging
import os
import sys
import time
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEEDER = Path(os.environ.get("SEEDER_DIR") or (HERE.parent if (HERE.parent / "extractor").exists()
                                               else Path.home() / "career-agent-seeder"))
sys.path.insert(0, str(SEEDER))
sys.path.insert(0, str(SEEDER / "scripts"))
os.environ.setdefault("GEMINI_MODELS", "gemini-3.1-flash-lite,gemini-3.5-flash-lite")

from extractor import ai_extractor as ax  # noqa: E402
from extractor.site_facts import locations, site_facts  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S")
log = logging.getLogger("enrich-new")
logging.getLogger("httpx").setLevel(logging.WARNING)  # request URLs can carry the key
PER_JOB = ("cities", "location_country")
KEYS_FILE = Path(os.environ.get("GEMINI_ENRICH_KEYS") or Path.home() / ".config/careeragent/secrets/gemini-enrich.keys")


def read_keys():
    keys = [ln.strip() for ln in KEYS_FILE.read_text().splitlines() if ln.strip() and not ln.strip().startswith("#")]
    if not keys:
        sys.exit(f"no keys in {KEYS_FILE}")
    return keys


def read_jsonl(path):
    out = []
    if Path(path).exists():
        for ln in open(path, encoding="utf-8"):
            if ln.strip():
                try:
                    out.append(json.loads(ln))
                except ValueError:
                    pass
    return out


def wants_ai(r):
    """A foreign job (SEEDER_GLOBAL, india False) keeps its rules-only metadata, except a SEEDER_GLOBAL_AI_SAMPLE share (default 100%: all enriched)."""
    if r.get("india") is not False:
        return True
    return zlib.crc32(r["fingerprint"].encode()) % 10000 < float(os.getenv("SEEDER_GLOBAL_AI_SAMPLE", "1")) * 10000


def estimate_job_tokens(job):
    # same as feat/india-v2's ai_extractor.estimate_job_tokens (not on main): ~4 chars per token + framing
    return len((job.get("description") or "")[:8000].strip()) // 4 + 80


def pack(jobs, budget=180000, max_jobs=int(os.getenv("ENRICH_MAX_JOBS", "115"))):  # more jobs per request = fewer requests against the daily cap; needs ENRICH_MAX_OUT above ~21K tokens per 115 jobs
    batch, tokens = [], 0
    for job in jobs:
        t = estimate_job_tokens(job)
        if batch and (tokens + t + (len(batch) + 1) * 250 > budget or len(batch) >= max_jobs):
            yield batch
            batch, tokens = [], 0
        batch.append(job)
        tokens += t
    if batch:
        yield batch


def fan(meta, r, rep):
    """The rep's metadata for one job: cities / location_country from this job's own location."""
    m = copy.deepcopy(meta)
    fields = [k for k in m.get("site_fields") or [] if k not in PER_JOB]
    own = locations(r.get("location"), r.get("detail_locations"))
    for k in PER_JOB:
        if k in own:
            m[k] = own[k]
            fields.append(k)
        elif not rep:
            m[k] = [] if k == "cities" else None
    if fields:
        m["site_fields"] = sorted(set(fields))
    else:
        m.pop("site_fields", None)
    return m


async def run(queue, rep_rows, reps_members, out, failed_path, retries=3):
    pool = ax.SlotPool(api_keys=read_keys())
    log.info("slots %d over %d keys", pool.total_slots, pool.num_keys)
    jobs = [{"id": r["fingerprint"], "fingerprint": r["fingerprint"], "group_id": r.get("group_id"),
             "company": r.get("company") or "Unknown", "title": r.get("title") or "Unknown",
             "description": r.get("text") or r.get("markdown") or "", "site_facts": site_facts(r) or None}
            for r in rep_rows]
    stats = {"ok": 0, "failed": 0, "tin": 0, "tout": 0}
    lock, sem = asyncio.Lock(), asyncio.Semaphore(max(1, pool.total_slots))
    by_fp = {r["fingerprint"]: r for r in queue}

    async def one(batch):
        async with sem:
            res = []
            for attempt in range(retries):
                try:
                    res = await ax.extract_batch_metadata_async(batch, pool, max_output_tokens=int(os.getenv("ENRICH_MAX_OUT", "32768")))
                    break
                except Exception as e:
                    log.warning("batch of %d failed (attempt %d): %s", len(batch), attempt + 1, type(e).__name__)
                    await asyncio.sleep(5 * (attempt + 1))
            lines, bad = [], []
            for job, meta in zip(batch, res):
                if not (meta and meta.get("core_title")):
                    bad += [job["fingerprint"]]
                    continue
                for fp in reps_members[job["fingerprint"]]:  # the rep itself, then its group mates
                    m = fan(meta, by_fp[fp], fp == job["fingerprint"])
                    lines.append(json.dumps({"fingerprint": fp, "structured_metadata": m}, ensure_ascii=False))
            bad += [j["fingerprint"] for j in batch[len(res):]]
            bad = [m for b in bad for m in reps_members[b]]
            async with lock:
                if lines:
                    out.write("\n".join(lines) + "\n")
                    out.flush()
                if bad:
                    failed_path.write("\n".join(json.dumps(by_fp[f], ensure_ascii=False, default=str) for f in bad) + "\n")
                    failed_path.flush()
                stats["ok"] += len(lines)
                stats["failed"] += len(bad)
                if res:
                    u = res[0].get("_tokens", {})
                    stats["tin"] += u.get("in", 0)
                    stats["tout"] += u.get("out", 0)
            log.info("batch %d jobs: %d ok, %d failed", len(batch), len(lines), len(bad))

    await asyncio.gather(*(one(b) for b in pack(jobs)))
    return stats


def apply_rows(queue, enriched, size=200):
    import freshness
    from database import pg
    conn = pg.connect()
    sent = 0
    rows = [freshness.to_row(r, enriched[r["fingerprint"]]) for r in queue if r["fingerprint"] in enriched]
    for i in range(0, len(rows), size):
        sent += pg.upsert_jobs(conn, rows[i:i + size])
    return sent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--queue", required=True)
    ap.add_argument("--out", default="enriched_new.jsonl")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--limit", type=int)
    a = ap.parse_args()
    t0 = time.time()
    queue = [r for r in read_jsonl(a.queue) if r.get("fingerprint")]
    if a.limit:
        queue = queue[:a.limit]
    done = {d["fingerprint"] for d in read_jsonl(a.out)}
    todo = [r for r in queue if r["fingerprint"] not in done and wants_ai(r)]
    log.info("queue %d, already enriched %d, to do %d", len(queue), len(queue) - len(todo), len(todo))
    # one representative per group (the first row); the rest ride on its metadata
    groups, reps_members = {}, {}
    for r in todo:
        g = r.get("group_id")
        rep = groups.setdefault(g, r["fingerprint"]) if g else r["fingerprint"]
        reps_members.setdefault(rep, []).append(r["fingerprint"])
    rep_rows = [r for r in todo if r["fingerprint"] in reps_members]
    failed_path = Path(str(a.out) + ".failed.jsonl")
    stats = {"ok": 0, "failed": 0, "tin": 0, "tout": 0}
    if rep_rows:
        with open(a.out, "a", encoding="utf-8") as out, open(failed_path, "w", encoding="utf-8") as bad:
            stats = asyncio.run(run(todo, rep_rows, reps_members, out, bad))
    total = len(todo)
    log.info("enriched %d, failed %d, tokens in %d out %d, %.0fs", stats["ok"], stats["failed"], stats["tin"],
             stats["tout"], time.time() - t0)
    if a.apply:
        enriched = {d["fingerprint"]: d["structured_metadata"] for d in read_jsonl(a.out)}
        log.info("upserted %d rows", apply_rows(queue, enriched))
    sys.exit(1 if total and stats["failed"] > 0.2 * total else 0)


if __name__ == "__main__":
    main()
