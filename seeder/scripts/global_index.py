#!/usr/bin/env python3
"""Index of every row the old worldwide pull fetched (global/results/w*.jsonl, ~19 GB): fingerprint, status, file, offset, length.
usage: global_index.py [--out PATH]   (a few minutes, read-only; later steps seek instead of scanning)
Two consumers: pipeline/reuse_global.py (rows with text, to skip fetching them again) and scripts/global_chunk.py (what is already done)."""
import argparse, glob, os

ap = argparse.ArgumentParser()
ap.add_argument("--src", default=os.environ.get("GLOBAL_OLD", "/mnt/wd-4tb/claude/global") + "/results")
ap.add_argument("--out", default=os.path.join(os.environ.get("CAD") or os.path.expanduser("~/careeragent-data"), "global-index.tsv"))
a = ap.parse_args()
tmp = a.out + ".tmp"
n = 0
with open(tmp, "w") as out:
    for f in sorted(glob.glob(f"{a.src}/w[12]-*.jsonl")):
        off = 0
        with open(f, "rb") as fh:
            for line in fh:
                i = line.find(b'"fingerprint": "')
                if 0 <= i < 40 and line.endswith(b"\n"):
                    j = line.find(b'"status": "', 0, 6000)
                    st = line[j + 11:line.find(b'"', j + 11)].decode().split(":")[0] if j >= 0 else "?"
                    out.write(f"{line[i+16:i+80].decode()}\t{st}\t{f}\t{off}\t{len(line)}\n")
                    n += 1
                off += len(line)
os.replace(tmp, a.out)
print(f"{n} rows indexed -> {a.out}")
