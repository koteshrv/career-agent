"""
Nightly JD canary: one known-good job per provider through the real pipeline,
asserting the result passes jd_quality.assess().

    python -m scripts.jd_canary [--offline] [--config scripts/jd_canary.json] [--provider X ...]

Live (default): fetch_jd_two_tier on each entry's `url` (detail -> HTTP/JSON-LD ->
Playwright, exactly as the seeder runs it). --offline: the entry's saved `fixture`
payload through text_from_raw (the parse a fetch or scripts/reclean applies), no
network. Entries without a url (live) or fixture (offline) are skipped.
Exit status 1 when any provider no longer passes, with one line per provider.
A live job that has closed shows as `expired`: replace its url in the config.

Cron (not installed; Pi, 03:30 nightly, mails/logs only on failure):
    30 3 * * * cd /path/to/career-agent-seeder && python -m scripts.jd_canary >> .data/logs/jd_canary.log 2>&1 || echo "JD canary failed" | logger -t seeder
"""
import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from fetcher.jd_fetcher import fetch_jd_two_tier, text_from_raw  # noqa: E402
from fetcher.jd_quality import assess  # noqa: E402


def check_offline(entry):
    payload = (ROOT / entry["fixture"]).read_text(encoding="utf-8")
    text = text_from_raw(entry.get("content_type") or "text/html", payload, entry.get("title", ""), entry.get("company", ""))
    q = assess(text, entry.get("title", ""), entry.get("company", ""))
    return {"ok": q["ok"], "status": "active" if q["ok"] else f"bad:{q['reason']}", "tier": "fixture", "chars": len(text)}


async def check_live(entry):
    info = {}
    text, status = await fetch_jd_two_tier(entry["url"], company=entry.get("company"), title=entry.get("title", ""),
                                           ats_provider=entry.get("provider"), info=info)
    ok = status == "active" and bool(text) and assess(text, entry.get("title", ""), entry.get("company", ""))["ok"]
    return {"ok": ok, "status": status, "tier": info.get("tier") or "-", "chars": len(text or "")}


def run(entries, offline=False):
    results = []
    for e in entries:
        if not e.get("fixture" if offline else "url"):
            continue
        try:
            r = check_offline(e) if offline else asyncio.run(check_live(e))
        except Exception as ex:  # a crash is a failure to report, not a reason to stop the sweep
            r = {"ok": False, "status": f"error:{type(ex).__name__}: {ex}"[:120], "tier": "-", "chars": 0}
        results.append({"provider": e["provider"], **r})
    return results


def summary(results, offline):
    lines = [f"JD canary ({'offline fixtures' if offline else 'live'}): "
             f"{sum(r['ok'] for r in results)}/{len(results)} providers pass"]
    for r in results:
        lines.append(f"  {'PASS' if r['ok'] else 'FAIL'}  {r['provider']:18} {r['status']:24} tier={r['tier']} chars={r['chars']}")
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--offline", action="store_true")
    ap.add_argument("--config", default=str(ROOT / "scripts" / "jd_canary.json"))
    ap.add_argument("--provider", action="append")
    a = ap.parse_args(argv)
    entries = json.loads(Path(a.config).read_text())
    if a.provider:
        entries = [e for e in entries if e["provider"] in a.provider]
    results = run(entries, a.offline)
    print(summary(results, a.offline))
    return 0 if results and all(r["ok"] for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
