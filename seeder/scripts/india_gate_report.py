#!/usr/bin/env python3
"""Run the India gate (listing stage: location only, no JD, no network) over a seeder DB.

    python3 scripts/india_gate_report.py --db seeder.db --out reports/india_gate_report.md

The DB is opened read-only. Company presence (database.geo.company_presence) is computed
over all of the company's rows in the DB.
"""
import argparse
import random
import sqlite3
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from database.geo import company_presence, india_gate_rule  # noqa: E402


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args(argv)

    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    rows = con.execute("SELECT company, location FROM seeded_jobs").fetchall()
    per_company = defaultdict(Counter)
    for company, loc in rows:
        per_company[company][loc] += 1
    presence = {c: company_presence(cnt.items()) for c, cnt in per_company.items()}
    cache, decided = {}, []
    for company, loc in rows:
        key = (loc, *presence[company])
        if key not in cache:
            cache[key] = india_gate_rule(loc, company_has_india=key[1], company_india_only=key[2])
        decided.append((company, loc, *cache[key]))

    by_decision = Counter(d for _, _, d, _ in decided)
    by_rule = Counter((d, r) for _, _, d, r in decided)
    out = [f"# India gate report (listing stage)\n", f"DB: `{args.db}`, {len(rows):,} listings, "
           f"{sum(h for h, _ in presence.values()):,} companies with an Indian listing, "
           f"{sum(o for _, o in presence.values()):,} India-only.\n", "## Decisions\n",
           "| decision | listings | share |", "|---|---:|---:|"]
    out += [f"| {d} | {n:,} | {n / len(rows):.1%} |" for d, n in by_decision.most_common()]
    out += ["\n## Rules\n", "| decision | rule | listings |", "|---|---|---:|"]
    out += [f"| {d} | {r} | {n:,} |" for (d, r), n in sorted(by_rule.items(), key=lambda x: (x[0][0], -x[1]))]
    rng = random.Random(args.seed)
    for decision in ("keep", "drop", "need_jd"):
        mine = [x for x in decided if x[2] == decision]
        top = Counter((loc, r) for _, loc, _, r in mine).most_common(40)
        out += [f"\n## {decision}: 40 most common locations\n", "| listings | location | rule |", "|---:|---|---|"]
        out += [f"| {n:,} | `{loc!r}` | {r} |" for (loc, r), n in top]
        out += [f"\n## {decision}: 100 random listings (seed {args.seed})\n", "| company | location | rule |", "|---|---|---|"]
        out += [f"| {c} | `{loc!r}` | {r} |" for c, loc, _, r in rng.sample(mine, min(100, len(mine)))]
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text("\n".join(out) + "\n")
    print(dict(by_decision))
    return 0


if __name__ == "__main__":
    sys.exit(main())
