"""
Builds config/host_limits.json from a pull's per-host stats (jd-pull/host_stats.json, made by
/mnt/wd-4tb/claude/scripts/host_stats.py). Thresholds are deliberately simple; the "why" field
records the measurement behind each rule.

    python3 scripts/gen_host_limits.py /mnt/wd-4tb/claude/jd-pull/host_stats.json config/host_limits.json
"""
import json
import sys

stats_path, out_path = sys.argv[1], sys.argv[2]
rules = {}

# Platform-wide rules first: tenants of these platforms behave alike.
PLATFORM = [
    {"match": "*.talentrecruit.com", "delay_s": 1.5, "concurrency": 1, "route": "home",
     "why": "every tenant blocked the NL, JP and RO VPN exits (403); 1,444/1,667 fetched fine from the home IP"},
    {"match": "*.darwinbox.in", "delay_s": 2.0, "concurrency": 1, "route": "any",
     "why": "browser renders: median ~30 s, p90 ~70-80 s, 17-20% timeouts at concurrency 2"},
    {"match": "*.darwinbox.com", "delay_s": 2.0, "concurrency": 1, "route": "any",
     "why": "browser renders, same behaviour as darwinbox.in tenants"},
]
for r in PLATFORM:
    rules[r["match"]] = r

for s in json.load(open(stats_path)):
    h, n = s["host"], s["n"]
    if s["throttled"] >= 5:
        # The runner already backs off exponentially on each 429 (DomainRateLimiter.penalize); a steady
        # 1.5 s at concurrency 1 keeps big throttling hosts (11k-job Oracle tenants) finishing in hours.
        rules[h] = {"match": h, "delay_s": 1.5, "concurrency": 1, "route": "any",
                    "why": f"{s['throttled']} HTTP 429 answers at 1 req/s in {n} fetches"}
    elif s["blocked"] and s["fail_rate"] >= 0.5 and not s["home_ip_worked"] and not h.endswith("talentrecruit.com"):
        rules[h] = {"match": h, "delay_s": 2.0, "concurrency": 1, "route": "home_candidate",
                    "why": f"blocked on every VPN exit tried ({s['blocked']} blocked of {n}); home IP not tried yet"}
    elif s["blocked"] >= 20 and not h.endswith("talentrecruit.com"):
        # Blocked on some exits only (Cognizant: Tokyo yes, Netherlands/Romania no): stay on the VPN, go slower.
        rules[h] = {"match": h, "delay_s": 2.0, "concurrency": 1, "route": "any",
                    "why": f"{s['blocked']} blocked of {n} on some VPN exits ({s['deferred']} deferred); others answered"}
    elif h.endswith((".darwinbox.in", ".darwinbox.com")):
        continue  # the platform rule covers it
    elif s["timeout_rate"] >= 0.15:
        rules[h] = {"match": h, "delay_s": 3.0 if s["timeout_rate"] >= 0.3 else 2.0, "concurrency": 1, "route": "any",
                    "why": f"slow host: {s['timeout_rate']:.0%} timeouts, p50 {s['p50_s']} s, p90 {s['p90_s']} s"}
    elif s["timeout_rate"] >= 0.03 and (s["p90_s"] or 0) >= 30:
        # Mostly fine but a slow tail (HCLTech, EY): one at a time, short gap, so the tail does not pile up.
        rules[h] = {"match": h, "delay_s": 1.0, "concurrency": 1, "route": "any",
                    "why": f"slow tail: {s['timeout_rate']:.0%} timeouts, p90 {s['p90_s']} s"}

out = sorted(rules.values(), key=lambda r: (not r["match"].startswith("*."), r["match"]))
json.dump(out, open(out_path, "w"), indent=1, ensure_ascii=False)
routes = {}
for r in out:
    routes[r["route"]] = routes.get(r["route"], 0) + 1
print(f"{len(out)} rules -> {out_path}; routes {routes}")
