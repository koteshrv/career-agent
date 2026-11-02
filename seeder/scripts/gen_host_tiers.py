#!/usr/bin/env python3
"""Per-host tally of recent description fetches -> $FRESH_ROOT/host_tiers.json (read by fetcher/host_tiers.py).
usage: gen_host_tiers.py --since 2026-11-02T06:00:00   (UTC, as fetched_at; ignore older results, e.g. from before a fetcher fix)"""
import argparse, collections, glob, json, os, time
from datetime import datetime, timezone
from urllib.parse import urlsplit

ap = argparse.ArgumentParser()
ap.add_argument("--since", required=True)
a = ap.parse_args()
root = os.environ["FRESH_ROOT"]
n, ok, last = collections.Counter(), collections.Counter(), {}
for f in glob.glob(f"{root}/fresh/*/results/new*.jsonl") + glob.glob(f"{root}/fresh/*/results/outcomes.jsonl"):
    for line in open(f, encoding="utf-8", errors="replace"):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        t = str(r.get("fetched_at") or "")
        if t < a.since:
            continue
        h = urlsplit(r.get("url") or "").netloc.lower()
        n[h] += 1
        ok[h] += bool(r.get("markdown")) or str(r.get("status", "")).split(":")[0] in ("expired", "inline")
        last[h] = max(last.get(h, ""), t)
out = {h: {"n": n[h], "ok": ok[h], "last_ts": datetime.strptime(last[h][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc).timestamp()} for h in n if h}
tmp = f"{root}/host_tiers.json.tmp"
json.dump(out, open(tmp, "w"))
os.replace(tmp, f"{root}/host_tiers.json")
print(f"{len(out)} hosts, {sum(1 for e in out.values() if e['n'] >= 10 and e['ok'] == 0)} dead")
