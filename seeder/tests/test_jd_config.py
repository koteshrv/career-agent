"""
config/ loading and validation, the per-rule canary and its alerts, and the quality
report's pass-rate drop flag. Uses node for the rule compile / fixture parse; no network.
"""
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fetcher import config as cfg
from scripts import alerts, jd_canary, jd_report, validate_rules as vr

ROOT = Path(__file__).resolve().parent.parent


def _override(files):
    """A SEEDER_CONFIG_DIR holding `files` ({relative path: dict | str})."""
    d = Path(tempfile.mkdtemp())
    for rel, body in files.items():
        p = d / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body if isinstance(body, str) else json.dumps(body))
    return d


def test_shipped_config_validates():
    assert vr.validate_all() == []


def test_schema_rejects_unknown_keys_wrong_types_and_missing_canary():
    s = vr._schema()
    rule = json.loads((ROOT / "config" / "jd_rules" / "lever.json").read_text())
    assert vr.check(rule, s["files"]["jd_rules"], s["defs"]) == []
    bad = {**rule, "extract": {"text": {"body": [{"path": "x", "titel": "typo"}]}}, "closed_status": "404"}
    del bad["canary"]
    errs = vr.check(bad, s["files"]["jd_rules"], s["defs"])
    assert any("missing required key 'canary'" in e for e in errs)
    assert any("closed_status: expected array" in e for e in errs)
    assert any("body[0]" in e for e in errs)  # the typo'd part matches none of the part forms


def test_override_dir_is_merged_and_a_bad_file_fails_loudly(monkeypatch):
    rule = json.loads((ROOT / "config" / "jd_rules" / "phenom.json").read_text())
    d = _override({"jd_quality.json": {"thresholds": {"too_short": 99}},
                   "jd_rules/phenom.json": {**rule, "fetch": "typo"}})
    monkeypatch.setenv("SEEDER_CONFIG_DIR", str(d))
    q = cfg.load("jd_quality.json")
    assert q["thresholds"] == {"too_short": 99} and q["signals"]  # key-by-key over the repo file
    errs = vr.validate_all()
    assert any("jd_rules/phenom.json: $: unknown key 'fetch'" in e for e in errs)
    (d / "jd_rules" / "phenom.json").write_text(json.dumps(rule))
    (d / "jd_cleaning.json").write_text(json.dumps({"tail_chrome": ["(unclosed"]}))
    assert any("jd_cleaning.json: tail_chrome[0]: bad regex" in e for e in vr.validate_all())
    (d / "jd_cleaning.json").unlink()
    (d / "jd_rules" / "phenom.json").write_text(json.dumps({**rule, "match": {**rule["match"], "url": ["(?<x>"]}}))
    assert any("node --validate" in e and "bad regex" in e for e in vr.validate_all())  # JS regex, compiled by node


def test_load_requires_the_file_unless_defaults_are_given(monkeypatch):
    monkeypatch.setenv("SEEDER_CONFIG_DIR", str(_override({})))
    assert cfg.load("nope.json", {"a": 1}) == {"a": 1}
    try:
        cfg.load("nope.json")
        raise AssertionError("expected FileNotFoundError")
    except FileNotFoundError:
        pass


def test_rule_canaries_offline_pass_and_a_broken_fixture_fails():
    entries = jd_canary.rule_canaries()
    assert {e["provider"] for e in entries} >= {"phenom", "lever", "tech-mahindra"}
    results = jd_canary.run(entries, offline=True)
    assert results and all(r["ok"] for r in results), [r for r in results if not r["ok"]]
    short = {**next(e for e in entries if e["provider"] == "lever"), "fixture_min_chars": 10**6}
    (r,) = jd_canary.run([short], offline=True)
    assert r["state"] == "DEGRADED" and not r["ok"]


def test_canary_alerts_only_when_something_fails(monkeypatch):
    sent = []
    monkeypatch.setattr(alerts, "_post", lambda url, payload: sent.append((url, payload)))
    monkeypatch.setenv("CANARY_TELEGRAM_BOT_TOKEN", "tok")
    monkeypatch.setenv("CANARY_TELEGRAM_CHAT_ID", "42")
    monkeypatch.setenv("CANARY_DISCORD_WEBHOOK", "https://discord.example/hook")
    assert jd_canary.main(["--offline", "--provider", "lever"]) == 0
    assert sent == []  # everything passed: no message
    d = Path(tempfile.mkdtemp())
    (d / "bad.html").write_text("<html><body>Loading...</body></html>")
    (d / "c.json").write_text(json.dumps([{"provider": "broken", "fixture": str(d / "bad.html"), "content_type": "text/html"}]))
    assert jd_canary.main(["--offline", "--config", str(d / "c.json"), "--provider", "broken", "--provider", "lever"]) == 1
    assert [u for u, _ in sent] == ["https://api.telegram.org/bottok/sendMessage", "https://discord.example/hook"]
    tg = sent[0][1]
    assert tg["chat_id"] == "42" and "broken" in tg["text"] and "lever" not in tg["text"]  # failures only
    assert "broken" in sent[1][1]["content"]


def test_alerts_without_config_send_nothing_and_never_raise(monkeypatch):
    for k in ("CANARY_TELEGRAM_BOT_TOKEN", "CANARY_TELEGRAM_CHAT_ID", "CANARY_DISCORD_WEBHOOK"):
        monkeypatch.delenv(k, raising=False)
    assert alerts.send("x") == []
    monkeypatch.setenv("CANARY_DISCORD_WEBHOOK", "https://discord.example/hook")

    def boom(url, payload):
        raise OSError("down")
    monkeypatch.setattr(alerts, "_post", boom)
    assert alerts.send("x") == []


def test_report_flags_a_pass_rate_drop_of_more_than_15_points(monkeypatch):
    def groups(passed, rows=100):
        return {("phenom", "careers.x.com"): {"rows": rows, "pass": passed, "closed": 0, "tiers": {}, "reasons": {}, "latency": [], "renders": 0}}
    prev = jd_report.pass_rates(groups(90))
    assert jd_report.pass_rate_drops(prev, jd_report.pass_rates(groups(76))) == {}  # 14 points: fine
    drops = jd_report.pass_rate_drops(prev, jd_report.pass_rates(groups(70)))
    assert drops == {"phenom careers.x.com": (90.0, 70.0)}
    assert jd_report.pass_rate_drops(jd_report.pass_rates(groups(9, 10)), jd_report.pass_rates(groups(1, 10))) == {}  # too few rows
    from collections import Counter
    g = {k: {**v, "tiers": Counter(), "reasons": Counter()} for k, v in groups(70).items()}
    out = jd_report.render(g, drops=drops)
    assert "70% (was 90%)" in out and "- phenom careers.x.com: 90% -> 70%" in out
