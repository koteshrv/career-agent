"""
fetcher/host_tiers.py: what earlier runs learned about a host, kept in $FRESH_ROOT/host_tiers.json (written by scripts/gen_host_tiers.py
from the results of recent runs). A host that gave no usable answer on 10+ attempts and not one success in the last 7 days is "dead":
the three-tier cascade (detail 45 s, HTTP 15 s, browser 40 s+) is skipped for it, so its jobs cost nothing now and are retried
after the entry ages out (or from another IP, when the file is regenerated). Without the file nothing is skipped.
"""
import json
import os
import time
from functools import lru_cache
from pathlib import Path

DEAD_AFTER = 10
DEAD_TTL_S = 7 * 86400


@lru_cache(maxsize=1)
def _table() -> dict:
    root = os.environ.get("FRESH_ROOT")
    try:
        return json.loads((Path(root) / "host_tiers.json").read_text(encoding="utf-8")) if root else {}
    except (OSError, ValueError):
        return {}


def dead(host: str) -> bool:
    if os.environ.get("HOST_LANE") in ("home", "retry"):  # the home-IP lane and the later-country rounds exist to retry exactly these hosts
        return False
    e = _table().get((host or "").lower())
    return bool(e) and e.get("n", 0) >= DEAD_AFTER and e.get("ok", 0) == 0 and time.time() - e.get("last_ts", 0) < DEAD_TTL_S


if __name__ == "__main__":
    import tempfile
    d = tempfile.mkdtemp()
    Path(d, "host_tiers.json").write_text(json.dumps({"a.com": {"n": 12, "ok": 0, "last_ts": time.time()}, "b.com": {"n": 12, "ok": 1, "last_ts": time.time()},
                                                     "c.com": {"n": 3, "ok": 0, "last_ts": time.time()}, "d.com": {"n": 50, "ok": 0, "last_ts": 1}}))
    os.environ["FRESH_ROOT"] = d
    assert dead("a.com") and dead("A.com") and not dead("b.com") and not dead("c.com") and not dead("d.com") and not dead("z.com")
    print("host_tiers self-check ok")
