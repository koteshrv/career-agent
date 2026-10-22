#!/usr/bin/env python3
"""
Measures enrichment cost on real JDs, with and without key_points, and projects throughput.
CONSUMES API QUOTA (2 passes over N jobs). Keys come from GEMINI_API_KEYS (never printed).

  python scripts/measure_enrichment.py .data/seeder.db --n 200 --batch-size 8 \
      --model-limits gemini-3.5-flash-lite=500,gemini-3.1-flash-lite=500 --tpm 250000

Reports per variant: avg input/output tokens per job, seconds per batch, failure rate, and
projected jobs/day = sum over models of keys * min(rpd * jobs_per_request, tpm * 1440 / tokens_per_job).
"""
import argparse
import asyncio
import json
import os
import sqlite3
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from extractor import ai_extractor as ax
from fetcher.jd_markdown import apply_format_hints, is_flat, repair


def load_jobs(db_path: str, n: int):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        rows = con.execute(
            "SELECT company, title, raw_description FROM seeded_jobs "
            "WHERE raw_description IS NOT NULL AND length(raw_description) > 200 ORDER BY id DESC LIMIT ?", (n,)
        ).fetchall()
    finally:
        con.close()
    return [{"company": c, "title": t, "raw_description": d} for c, t, d in rows]


async def run_variant(jobs, pool, batch_size: int, key_points: bool) -> dict:
    prev = os.environ.get("ENRICH_KEY_POINTS")
    os.environ["ENRICH_KEY_POINTS"] = "1" if key_points else "0"
    try:
        t_in = t_out = batches = failed = 0
        flat = hinted = hints_n = matched = hint_chars = 0
        secs = 0.0
        for i in range(0, len(jobs), batch_size):
            batch = jobs[i:i + batch_size]
            res = await ax.extract_batch_metadata_async(batch, pool, http_client=object())
            batches += 1
            failed += sum(1 for r in res if "schema_version" not in r)
            for job, r in zip(batch, res):
                md = repair((job["raw_description"] or "")[:8000].strip())
                if not is_flat(md):
                    continue
                flat += 1
                hints = r.get("format_hints") or []
                hinted += bool(hints)
                hints_n += len(hints)
                hint_chars += len(json.dumps(hints)) if hints else 0
                matched += sum(apply_format_hints(md, hints[:k + 1]) != apply_format_hints(md, hints[:k]) for k in range(len(hints)))
            tok = next((r["_tokens"] for r in res if "_tokens" in r), {})
            t_in += tok.get("in", 0)
            t_out += tok.get("out", 0)
            secs += next((r["_elapsed_sec"] for r in res if "_elapsed_sec" in r), 0.0)
    finally:
        if prev is None:
            os.environ.pop("ENRICH_KEY_POINTS", None)
        else:
            os.environ["ENRICH_KEY_POINTS"] = prev
    n = len(jobs) or 1
    return {"jobs": len(jobs), "in_per_job": t_in / n, "out_per_job": t_out / n, "sec_per_batch": secs / max(batches, 1),
            "fail_rate": failed / n,
            # format_hints: output tokens are per batch, so hint cost is estimated from its JSON size (chars/4)
            "flat_share": flat / n, "hint_tokens_per_flat": hint_chars / 4 / max(flat, 1),
            "hint_match_share": matched / max(hints_n, 1), "flat_with_hints": hinted / max(flat, 1)}


def project(stats: dict, keys: int, model_limits: dict, tpm: int = 0) -> float:
    """Jobs/day if every key runs every model at its limits (requests/day, optional tokens/minute)."""
    per_job_tokens = (stats["in_per_job"] + stats["out_per_job"]) or 1
    jobs_per_req = stats["batch_size"] * (1 - stats["fail_rate"])
    total = 0.0
    for rpd in model_limits.values():
        cap = rpd * jobs_per_req
        if tpm:
            cap = min(cap, tpm * 1440 / per_job_tokens * (1 - stats["fail_rate"]))
        total += keys * cap
    return total


def report(name: str, stats: dict, keys: int, model_limits: dict, tpm: int) -> str:
    return (f"{name:<14} in/job={stats['in_per_job']:.0f} out/job={stats['out_per_job']:.0f} "
            f"s/batch={stats['sec_per_batch']:.1f} fail={stats['fail_rate']:.1%} "
            f"projected jobs/day={project(stats, keys, model_limits, tpm):,.0f} "
            f"| format_hints: flat={stats['flat_share']:.1%} answered={stats['flat_with_hints']:.1%} "
            f"~tokens/flat={stats['hint_tokens_per_flat']:.0f} matched={stats['hint_match_share']:.1%}")


def parse_limits(s: str) -> dict:
    return {k.strip(): int(v) for k, v in (p.split("=") for p in s.split(",") if p.strip())}


async def main_async(args) -> int:
    jobs = load_jobs(args.db, args.n)
    if not jobs:
        print("no jobs with a raw_description in that DB")
        return 1
    limits = parse_limits(args.model_limits) if args.model_limits else dict(ax.models_from_env())
    pool = ax.SlotPool(models_config=list(limits.items()))
    if not pool.total_slots:
        print("no API keys configured (GEMINI_API_KEYS)")
        return 1
    keys = pool.num_keys
    print(f"{len(jobs)} jobs, batch size {args.batch_size}, {keys} key(s), models: {', '.join(limits)}")
    for name, kp in (("no key_points", False), ("key_points", True)):
        stats = await run_variant(jobs, pool, args.batch_size, kp)
        stats["batch_size"] = args.batch_size
        print(report(name, stats, keys, limits, args.tpm))
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("db", help="seeder SQLite path (opened read-only)")
    ap.add_argument("--n", type=int, default=200)
    ap.add_argument("--batch-size", type=int, default=ax.default_batch_size())
    ap.add_argument("--model-limits", help="model=requests_per_day,... (default: GEMINI_MODELS / built-in list)")
    ap.add_argument("--tpm", type=int, default=0, help="per-model tokens/minute limit (0 = ignore)")
    sys.exit(asyncio.run(main_async(ap.parse_args())))


if __name__ == "__main__":
    main()
