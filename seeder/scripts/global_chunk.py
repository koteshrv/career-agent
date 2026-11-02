#!/usr/bin/env python3
"""One chunk of the worldwide pull: a run folder whose work/new.jsonl holds the next slice of the not-yet-fetched rows.
usage: global_chunk.py --run-dir DIR --stride K --phase P [--max N]
The source is the old pull's work lists (global/work/w1-*, w2-*, ~2.7M rows). A row is left out when it is done: fetched by the
old pull (global-index.tsv, any non-retry status), loaded by an earlier chunk (global-done.tsv), already in the jobs table
(fresh/known.tsv), or a job-board page (the home lane's). The chunk takes the rows whose crc32(fingerprint) % K == P, a uniform
sample of every board, so no host sees a burst (the work lists are grouped board by board)."""
import argparse, glob, json, os, sys, zlib
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
ap = argparse.ArgumentParser()
ap.add_argument("--run-dir", required=True)
ap.add_argument("--stride", type=int, default=27)
ap.add_argument("--phase", type=int, required=True)
ap.add_argument("--max", type=int, default=0)
ap.add_argument("--work", default="/mnt/wd-4tb/claude/global/work")
ap.add_argument("--index", default=os.path.expanduser("~/careeragent-data/global-index.tsv"))
ap.add_argument("--done", default=os.path.expanduser("~/careeragent-data/global-done.tsv"))
ap.add_argument("--known", default=os.path.expanduser("~/careeragent-data/pipeline/fresh/known.tsv"))
a = ap.parse_args()
RETRY = {"blocked", "uncertain", "error", "throttled", "?"}
HOME = ("linkedin.com", "indeed.com", "instahyre.com", "glassdoor.com", "glassdoor.co.in", "naukri.com")

done = set()
if os.path.exists(a.index):
    for l in open(a.index):
        fp, st = l.split("\t", 2)[:2]
        if st not in RETRY: done.add(fp)
for path in (a.done, a.known):
    if os.path.exists(path):
        done.update(l.split("\t", 1)[0].strip() for l in open(path))
d = Path(a.run_dir); (d / "work").mkdir(parents=True, exist_ok=True); (d / "results").mkdir(exist_ok=True)
for name in ("boards.jsonl", "listings.jsonl"):
    (d / name).touch()  # freshness.read_day opens them; a worldwide chunk has no boards of its own
n = skipped = 0
with open(d / "work" / "new.jsonl", "w", encoding="utf-8") as out:
    for f in sorted(glob.glob(f"{a.work}/w[12]-*.jsonl")):
        for line in open(f, encoding="utf-8", errors="replace"):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            fp = r.get("fingerprint")
            if not fp or zlib.crc32(fp.encode()) % a.stride != a.phase % a.stride:
                continue
            if fp in done or urlsplit(r.get("url") or "").netloc.lower().endswith(HOME):
                skipped += 1; continue
            out.write(json.dumps(r, ensure_ascii=False) + "\n"); n += 1
            if a.max and n >= a.max:
                break
        if a.max and n >= a.max:
            break
print(json.dumps({"rows": n, "skipped_done": skipped, "phase": a.phase, "stride": a.stride, "done_known": len(done)}))
