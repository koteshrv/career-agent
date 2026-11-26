"""
Backfill input: re-reads the getro/consider boards of providers.json through the bridge and writes `url,company` (the real
employer of every listed job) for career-agent-api scripts/backfill-aggregator-employer.sql. The DB does not hold the employer:
pull_listings overwrote it with the board name before the fix in scripts/freshness.py (EMPLOYER_PROVIDERS).

    python3 scripts/employer_map.py employer_map.csv [--workers 4] [--board "Accel (portfolio)"]

Run it from a host the boards answer (the pipeline's VPN lane); read-only, writes only the CSV.
"""
import argparse
import csv
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PROVIDERS = ("getro", "consider")


def employers(jobs):
    """(url, employer) of the jobs that name one."""
    return [(j["url"], j["employer"].strip()) for j in jobs if j.get("url") and (j.get("employer") or "").strip()]


def pull(entry):
    r = subprocess.run(["node", "sources/bridge.mjs", json.dumps(entry)], cwd=REPO, capture_output=True, text=True, timeout=2700)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or "").strip()[-200:])
    data = json.loads(r.stdout.strip() or "[]")
    return employers(data if isinstance(data, list) else data.get("jobs", []))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--board", action="append", default=[], help="only this board (repeatable)")
    a = ap.parse_args()
    boards = [e for e in json.loads((REPO / "providers.json").read_text(encoding="utf-8"))
              if e.get("provider") in PROVIDERS and (not a.board or (e.get("company") or e.get("name")) in a.board)]

    def one(e):
        try:
            return pull(e)
        except Exception as ex:  # one board failing never stops the rest; its jobs just stay unmapped
            print(f"{e.get('company') or e.get('name')}: {ex}", file=sys.stderr)
            return []

    with ThreadPoolExecutor(a.workers) as ex, open(a.out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["url", "company"])
        n = 0
        for rows in ex.map(one, boards):
            w.writerows(rows)
            n += len(rows)
    print(f"{len(boards)} boards, {n} mapped urls -> {a.out}")


if __name__ == "__main__":
    main()
