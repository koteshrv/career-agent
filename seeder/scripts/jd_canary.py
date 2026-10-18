"""
JD canary: one known-good job per detail rule (config/jd_rules/<id>.json `canary`), plus
the page-tier entries in scripts/jd_canary.json, asserting the pipeline still turns
each into a passing JD.

    python -m scripts.jd_canary [--offline] [--config scripts/jd_canary.json] [--provider X ...] [--no-rules] [--no-alert]

Live (default): a rule's canary.url goes through the detail tier (fetch_jd_detail, the
rule itself); it must answer via that rule with text that passes jd_quality.assess and
is at least canary.expect_min_chars long, else the rule FAILs (or is DEGRADED: passes,
but shorter than expected). Page entries (jd_canary.json) run fetch_jd_two_tier.
--offline: each rule's canary.fixture (a saved response) through its parser (node
sources/fetch-detail.mjs --fixtures), at least canary.fixture_min_chars long; page
entries' `fixture` through text_from_raw. No network; for CI.

Any FAIL / DEGRADED: exit 1, and the summary of those lines goes to Telegram
(CANARY_TELEGRAM_BOT_TOKEN + CANARY_TELEGRAM_CHAT_ID) and/or Discord
(CANARY_DISCORD_WEBHOOK). Everything passing sends nothing. A live job that has closed
shows as `expired`: replace its canary.url.

Cron (not installed; Pi, 03:30 nightly, env from the seeder's .env):
    30 3 * * * cd /path/to/career-agent-seeder && set -a && . ./.env && set +a && python -m scripts.jd_canary >> .data/logs/jd_canary.log 2>&1
"""
import argparse
import asyncio
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from fetcher.jd_fetcher import clean_jd_text, fetch_jd_detail, fetch_jd_two_tier, text_from_raw  # noqa: E402
from fetcher.jd_quality import assess  # noqa: E402
from scripts import alerts  # noqa: E402
from scripts.validate_rules import rule_files, validate_all  # noqa: E402


def rule_canaries():
    """One entry per jd_rules file with a canary block."""
    out = []
    for name, p in rule_files().items():
        try:
            rule = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:
            continue  # validate_all reports it
        c = rule.get("canary") if isinstance(rule, dict) else None
        if isinstance(c, dict):
            out.append({"provider": name[:-5], "rule": True, "title": "", "company": "", **c})
    return out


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


def _fixture_results():
    """id -> {text, closed, final} | {error} for every rule fixture, one node call."""
    r = subprocess.run(["node", str(ROOT / "sources" / "fetch-detail.mjs"), "--fixtures"], cwd=str(ROOT),
                       capture_output=True, text=True, timeout=120)
    try:
        rows = json.loads(r.stdout)
    except ValueError:
        err = (r.stderr or r.stdout).strip()[:200]
        return {"*": {"error": f"node --fixtures failed: {err}"}}
    return {x["id"]: x for x in rows if isinstance(x, dict)}


def check_rule_offline(entry, fixtures):
    r = fixtures.get(entry["provider"]) or fixtures.get("*") or {"error": "no fixture result"}
    text = r.get("text") or ""
    floor = entry.get("fixture_min_chars", entry.get("expect_min_chars", 1))
    if r.get("error"):
        return {"ok": False, "state": "FAIL", "status": f"error:{r['error']}"[:120], "tier": "fixture", "chars": 0}
    if r.get("closed") or not text:
        return {"ok": False, "state": "FAIL", "status": "closed" if r.get("closed") else "empty", "tier": "fixture", "chars": 0}
    if len(text) < floor:
        return {"ok": False, "state": "DEGRADED", "status": f"short:<{floor}", "tier": "fixture", "chars": len(text)}
    return {"ok": True, "state": "PASS", "status": "parsed", "tier": "fixture", "chars": len(text)}


async def check_rule_live(entry):
    """The rule itself, through the detail tier: it must answer, via this rule, with a passing JD."""
    title, company = entry.get("title", ""), entry.get("company", "")
    d = await fetch_jd_detail(entry["url"], company, title, ats_provider=entry["provider"])
    res = {"ok": False, "state": "FAIL", "tier": "detail", "chars": 0}
    if not d:
        return {**res, "status": "no_answer"}
    if d.get("via") != entry["provider"]:
        return {**res, "status": f"routed:{d.get('via')}"}
    if d.get("closed"):
        return {**res, "status": "expired"}
    text = clean_jd_text(d.get("text") or "", title, company) or ""
    q = assess(text, title, company)
    res["chars"] = len(text)
    if not q["ok"]:
        return {**res, "status": f"bad:{q['reason']}"}
    if len(text) < entry.get("expect_min_chars", 0):
        return {**res, "state": "DEGRADED", "status": f"short:<{entry['expect_min_chars']}"}
    return {**res, "ok": True, "state": "PASS", "status": "active"}


def run(entries, offline=False):
    results = []
    fixtures = None
    for e in entries:
        if not e.get("fixture" if offline else "url"):
            continue
        try:
            if e.get("rule"):
                if offline:
                    fixtures = fixtures if fixtures is not None else _fixture_results()
                    r = check_rule_offline(e, fixtures)
                else:
                    r = asyncio.run(check_rule_live(e))
            else:
                r = check_offline(e) if offline else asyncio.run(check_live(e))
        except Exception as ex:  # a crash is a failure to report, not a reason to stop the sweep
            r = {"ok": False, "status": f"error:{type(ex).__name__}: {ex}"[:120], "tier": "-", "chars": 0}
        r.setdefault("state", "PASS" if r["ok"] else "FAIL")
        results.append({"provider": e["provider"], "kind": "rule" if e.get("rule") else "page", **r})
    return results


def _line(r):
    return f"  {r['state']:8} {r.get('kind', 'page'):4} {r['provider']:18} {r['status']:24} tier={r['tier']} chars={r['chars']}"


def summary(results, offline, only_failures=False):
    mode = "offline fixtures" if offline else "live"
    lines = [f"JD canary ({mode}): {sum(r['ok'] for r in results)}/{len(results)} pass"]
    lines += [_line(r) for r in results if not (only_failures and r["ok"])]
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--offline", action="store_true")
    ap.add_argument("--config", default=str(ROOT / "scripts" / "jd_canary.json"), help="page-tier canaries (JSON list)")
    ap.add_argument("--provider", action="append")
    ap.add_argument("--no-rules", action="store_true", help="skip the per-rule canaries")
    ap.add_argument("--no-alert", action="store_true", help="print only, never send")
    a = ap.parse_args(argv)
    entries = json.loads(Path(a.config).read_text())
    if not a.no_rules:
        entries += rule_canaries()
    if a.provider:
        entries = [e for e in entries if e["provider"] in a.provider]
    results = run(entries, a.offline)
    if not a.no_rules:
        results += [{"provider": "config", "kind": "conf", "ok": False, "state": "FAIL", "status": e[:120], "tier": "-", "chars": 0}
                    for e in validate_all()]
    print(summary(results, a.offline))
    ok = bool(results) and all(r["ok"] for r in results)
    if not ok and not a.no_alert:
        alerts.send(summary(results, a.offline, only_failures=True))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
