"""
fetcher/host_limits.py — per-host pacing learned from real pulls (config/host_limits.json).

Each rule: {"match": "careers.techmahindra.com" | "*.darwinbox.in", "delay_s": float,
"concurrency": int, "route": "any" | "home" | "home_candidate", "why": str}.
A host's own rule wins over a "*.suffix" rule; a host with no rule gets the defaults.
`route` tells the orchestration which network to fetch from: "home" hosts block VPN/datacenter
IPs but answer a residential IP; "home_candidate" hosts blocked every VPN exit tried so far.
Regenerate with scripts/gen_host_limits.py from a pull's results.
"""
import json
from functools import lru_cache
from pathlib import Path
from typing import Dict, Optional

CONFIG = Path(__file__).resolve().parent.parent / "config" / "host_limits.json"


@lru_cache(maxsize=1)
def _rules(path: str = str(CONFIG)) -> Dict[str, Dict]:
    try:
        rules = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {r["match"].lower(): r for r in rules if isinstance(r, dict) and r.get("match")}


def limits_for(host: Optional[str]) -> Dict:
    """The rule for this host ({} when none): exact host first, then the longest matching *.suffix."""
    host = (host or "").lower().split(":")[0]
    rules = _rules()
    if host in rules:
        return rules[host]
    best = None
    for match, rule in rules.items():
        if match.startswith("*.") and (host.endswith(match[1:]) or host == match[2:]):
            if best is None or len(match) > len(best[0]):
                best = (match, rule)
    return best[1] if best else {}


if __name__ == "__main__":
    import tempfile
    tmp = Path(tempfile.mkdtemp()) / "host_limits.json"
    tmp.write_text(json.dumps([
        {"match": "*.darwinbox.in", "delay_s": 2.0, "concurrency": 1},
        {"match": "sbilife.darwinbox.in", "delay_s": 3.0, "concurrency": 1},
        {"match": "*.talentrecruit.com", "route": "home"},
    ]))
    CONFIG_BACKUP = CONFIG
    _rules.cache_clear()
    globals()["CONFIG"] = tmp
    _rules.__wrapped__.__defaults__ = (str(tmp),)
    assert limits_for("sbilife.darwinbox.in")["delay_s"] == 3.0, "exact host beats the pattern"
    assert limits_for("kotaksecurities.darwinbox.in")["delay_s"] == 2.0, "pattern applies to other tenants"
    assert limits_for("altenindia.talentrecruit.com")["route"] == "home"
    assert limits_for("careers.example.com") == {}, "no rule = defaults"
    assert limits_for("evildarwinbox.in") == {}, "suffix match needs the dot"
    print("host_limits self-check ok")
