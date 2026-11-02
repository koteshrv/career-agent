#!/usr/bin/env python3
"""One chunk of the worldwide pull: a run folder whose work/new.jsonl holds the next slice of the not-yet-fetched rows.
usage: global_chunk.py --run-dir DIR --stride K --phase P [--max N]
The source is the old pull's work lists (global/work/w1-*, w2-*, ~2.7M rows). A row is left out when it is done: fetched by the
old pull (global-index.tsv, any non-retry status), loaded by an earlier chunk (global-done.tsv), already in the jobs table
(fresh/known.tsv), or a job-board page (the home lane's). The chunk is bucket P of K (crc32(fingerprint) % K), a uniform
sample of every board, so no host sees a burst (the work lists are grouped board by board)."""
import argparse, glob, json, os, sys, zlib
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
ap = argparse.ArgumentParser()
ap.add_argument("--run-dir", required=True)
ap.add_argument("--stride", type=int, default=200, help="number of buckets = chunks")
ap.add_argument("--phase", type=int, required=True)
ap.add_argument("--max", type=int, default=0)
ap.add_argument("--bucket-dir", default=os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "global-buckets"))
ap.add_argument("--work", default=os.environ.get("GLOBAL_OLD", "/mnt/wd-4tb/claude/global") + "/work")
ap.add_argument("--index", default=os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "global-index.tsv"))
ap.add_argument("--done", default=os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "global-done.tsv"))
ap.add_argument("--known", default=os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "pipeline/fresh/known.tsv"))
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
# One pass over the 4 GB of work lists writes B bucket files (crc32(fingerprint) % B); a chunk is then one small bucket, so the big files are read once, not per chunk.
bdir = Path(a.bucket_dir)
if not (bdir / ".built").exists():
    bdir.mkdir(parents=True, exist_ok=True)
    outs = [open(bdir / f"b{i:03d}.jsonl", "w", encoding="utf-8") for i in range(a.stride)]
    for f in sorted(glob.glob(f"{a.work}/w[12]-*.jsonl")):
        for line in open(f, encoding="utf-8", errors="replace"):
            i = line.find('"fingerprint": "')
            if 0 <= i < 40:
                outs[zlib.crc32(line[i + 16:i + 80].encode()) % a.stride].write(line if line.endswith("\n") else line + "\n")
    for o in outs:
        o.close()
    (bdir / ".built").write_text(str(a.stride))
if int((bdir / ".built").read_text()) != a.stride:
    sys.exit("bucket dir was built with another --stride; delete it to rebuild")
n = skipped = 0
with open(d / "work" / "new.jsonl", "w", encoding="utf-8") as out:
    for line in open(bdir / f"b{a.phase % a.stride:03d}.jsonl", encoding="utf-8", errors="replace"):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        fp = r.get("fingerprint")
        if not fp or fp in done or urlsplit(r.get("url") or "").netloc.lower().endswith(HOME):
            skipped += 1; continue
        out.write(json.dumps(r, ensure_ascii=False) + "\n"); n += 1
        if a.max and n >= a.max:
            break
print(json.dumps({"rows": n, "skipped_done": skipped, "phase": a.phase, "stride": a.stride, "done_known": len(done)}))
