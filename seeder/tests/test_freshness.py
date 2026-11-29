"""Every safety net of the daily freshness run, on fixtures: no database, nothing on the shared disk."""
import importlib.util
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from database import freshness as fr
from database.freshness import BoardState, decide_board, plan_run
from database.groups import group_id

NOW = datetime(2026, 11, 1, tzinfo=timezone.utc)
spec = importlib.util.spec_from_file_location("freshness_script", Path(__file__).parent.parent / "scripts" / "freshness.py")
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)


def fps(n, prefix="a"):
    return {f"{prefix}{i}" for i in range(n)}


def st(**k):
    return BoardState("B", first_run_at=NOW - timedelta(days=100), **k)


def test_clean_run_closes_only_what_is_gone_and_verifies():
    s = st(last_listed=10)
    d = decide_board(s, fps(9), fps(10), None, False, NOW)
    assert d.close == {"a9"} and d.outcome == "clean" and d.verified and s.last_verified_at == NOW and s.last_listed == 9


def test_error_closes_nothing():
    d = decide_board(st(last_ok_at=NOW, last_listed=10), set(), fps(10), "boom", False, NOW)
    assert d.close == set() and d.outcome == "error" and not d.verified


def test_partial_listing_closes_nothing_and_keeps_the_baseline():
    s = st(last_listed=100)
    d = decide_board(s, fps(40), fps(100), None, False, NOW)
    assert d.close == set() and d.outcome == "partial" and s.last_listed == 100 and not d.verified


def test_partial_uses_active_rows_on_the_first_run():
    d = decide_board(st(), fps(40), fps(100), None, False, NOW)
    assert d.outcome == "partial" and d.close == set()


def test_truncated_closes_nothing():
    d = decide_board(st(last_listed=10), fps(9), fps(10), None, True, NOW)
    assert d.outcome == "truncated" and d.close == set() and not d.verified


def test_a_lasting_drop_is_believed_after_three_stable_runs_and_a_flaky_one_is_not():
    s, active = st(last_listed=100), fps(100)
    assert decide_board(s, fps(40), active, None, False, NOW).outcome == "partial"
    assert decide_board(s, fps(10), active, None, False, NOW).outcome == "partial"  # a different count: starts over
    assert decide_board(s, fps(10), active, None, False, NOW).outcome == "partial"
    # third stable run: the guard lets go, and the per-board brake still stands in the way of the big close
    d = decide_board(s, fps(10), active, None, False, NOW)
    assert d.outcome == "board_brake" and s.last_listed == 10
    assert decide_board(s, fps(10), active, None, False, NOW, release=True).close == active - fps(10)


def test_board_brake_holds_then_a_person_releases():
    active, listed = fps(100), fps(60)
    d = decide_board(st(last_listed=100), listed, active, None, False, NOW)
    assert d.outcome == "board_brake" and d.close == set() and not d.verified
    assert decide_board(st(last_listed=100), listed, active, None, False, NOW, release=True).close == active - listed


def test_board_brake_catches_a_url_shape_change():
    d = decide_board(st(last_listed=100), fps(100, "new"), fps(100), None, False, NOW)
    assert d.outcome == "board_brake" and d.close == set()


def test_board_brake_leaves_small_boards_alone():
    assert decide_board(st(last_listed=3), fps(1), fps(3), None, False, NOW).close == {"a1", "a2"}
    assert decide_board(st(last_listed=30), fps(15), fps(30), None, False, NOW).close == fps(30) - fps(15)


def test_empty_board_waits_14_days():
    s = st(last_nonempty_at=NOW - timedelta(days=13), empty_runs=12, last_listed=5)
    d = decide_board(s, set(), fps(5), None, False, NOW)
    assert d.outcome == "empty" and d.close == set()
    s = st(last_nonempty_at=NOW - timedelta(days=14), empty_runs=12, last_listed=5)
    d = decide_board(s, set(), fps(5), None, False, NOW)
    assert d.outcome == "empty_expire" and d.close == fps(5) and d.reason == "e"


def test_empty_net_needs_runs_not_just_days():
    s = st(last_nonempty_at=NOW - timedelta(days=30), empty_runs=0)
    assert decide_board(s, set(), fps(5), None, False, NOW).close == set()


def test_a_board_that_lists_again_resets_the_empty_count():
    s = st(last_nonempty_at=NOW - timedelta(days=13), empty_runs=12, last_listed=5)
    decide_board(s, fps(5), fps(5), None, False, NOW)
    assert s.empty_runs == 0 and s.last_nonempty_at == NOW


def test_chronic_board_hides_at_14_and_expires_at_60():
    s = st(last_ok_at=NOW - timedelta(days=13), fail_runs=12)
    assert decide_board(s, set(), fps(5), "x", False, NOW).outcome == "error"
    s = st(last_ok_at=NOW - timedelta(days=14), fail_runs=12)
    d = decide_board(s, set(), fps(5), "x", False, NOW)
    assert d.hide and d.close == set() and s.hidden
    assert not decide_board(s, set(), fps(5), "x", False, NOW).hide  # once
    s = st(last_ok_at=NOW - timedelta(days=60), fail_runs=50)
    d = decide_board(s, set(), fps(5), "x", False, NOW)
    assert d.outcome == "chronic_expire" and d.close == fps(5) and d.reason == "c"


def test_a_gap_in_the_cron_is_not_a_chronic_board():
    s = st(last_ok_at=NOW - timedelta(days=90), fail_runs=0)
    d = decide_board(s, set(), fps(5), "x", False, NOW)
    assert d.outcome == "error" and not d.hide and d.close == set()


def test_a_hidden_board_that_answers_is_unhidden():
    s = st(last_ok_at=NOW - timedelta(days=20), fail_runs=20, hidden=True, last_listed=5)
    d = decide_board(s, fps(5), fps(5), None, False, NOW)
    assert d.unhide and not s.hidden and s.fail_runs == 0


def run(boards, listed, known, db, **k):
    return plan_run(boards, listed, known, db, {}, {}, NOW, **k)


def test_run_brake_closes_nothing_at_all():
    # 90 boards losing 25 of 100 each: no board brake, but 2,250 is over the 2,000 floor and 5% of 9,000
    active = {f"b{i}_{j}": f"b{i}" for i in range(90) for j in range(100)}
    db = {fp: {"status": "active", "group_id": None} for fp in active}
    boards = {f"b{i}": {} for i in range(90)}
    listed = {f"b{i}": {f"b{i}_{j}" for j in range(75)} for i in range(90)}
    p = run(boards, listed, active, db)
    assert p.run_brake and p.closes == [] and p.held_closes == 2250
    assert {d.outcome for d in p.decisions} == {"run_brake"}
    assert not any(d.verified for d in p.decisions)
    p = run(boards, listed, active, db, allow_mass_close=True)
    assert not p.run_brake and len(p.closes) == 2250


def test_a_normal_day_passes_the_run_brake():
    active = {f"b{i}_{j}": f"b{i}" for i in range(50) for j in range(100)}
    db = {fp: {"status": "active", "group_id": None} for fp in active}
    listed = {f"b{i}": {f"b{i}_{j}" for j in range(75)} for i in range(50)}
    p = run({f"b{i}": {} for i in range(50)}, listed, active, db)
    assert not p.run_brake and len(p.closes) == 1250


def test_a_board_not_reached_is_untouched_and_only_its_own_jobs_close():
    known = {"x1": "A", "x2": "A", "y1": "B", "w1": "waas"}
    db = {fp: {"status": "active", "group_id": None} for fp in known}
    db["manual"] = {"status": "active", "group_id": None}  # never in known: submitted some other way
    p = run({"A": {}}, {"A": {"x1"}}, known, db)
    assert [c[0] for c in p.closes] == ["x2"]


def test_a_url_another_board_lists_is_not_gone():
    known = {"x1": "A", "x2": "A"}
    db = {fp: {"status": "active", "group_id": None} for fp in known}
    p = run({"A": {}, "B": {}}, {"A": {"x1"}, "B": {"x2"}}, known, db)
    assert p.closes == []


def test_group_shrinks_then_disappears():
    known = {"m1": "A", "m2": "A", "m3": "A", "s1": "A"}
    db = {"m1": {"status": "active", "group_id": "G"}, "m2": {"status": "active", "group_id": "G"},
          "m3": {"status": "active", "group_id": "G"}, "s1": {"status": "active", "group_id": "H"}}
    p = run({"A": {}}, {"A": {"m1", "m2", "s1"}}, known, db)
    assert p.groups == {"groups_shrunk": 1, "groups_gone": 0} and [c[0] for c in p.closes] == ["m3"]
    p = run({"A": {}}, {"A": {"m1", "m2", "m3"}}, known, db)
    assert p.groups == {"groups_shrunk": 0, "groups_gone": 1} and [c[0] for c in p.closes] == ["s1"]


def test_reopen_only_what_this_pipeline_closed():
    known = {"x1": "A", "x2": "A", "x3": "A"}
    db = {"x1": {"status": "expired", "group_id": None}, "x2": {"status": "expired", "group_id": None},
          "x3": {"status": "active", "group_id": None}}
    p = run({"A": {}}, {"A": {"x1", "x2", "x3"}}, known, db, closed_by_us={"x1"})
    assert p.reopen == ["x1"]


def test_repost_links_a_new_url_to_the_closed_one_of_the_same_role():
    known = {"old": "A", "new": "A", "other": "A"}
    roles = {"old": "r", "new": "r", "other": "z"}
    db = {"old": {"status": "expired", "group_id": None}, "other": {"status": "active", "group_id": None}}
    p = run({"A": {}}, {"A": {"new", "other"}}, known, db, roles=roles, new_fps=["new"])
    assert p.reposts == [("new", "old")]


def test_new_jobs_join_the_group_of_a_renamed_company():
    jd = "Build backend services in Java. " * 20
    raw = {"company": "Maxhealthcarecareers", "title": "Nurse - Pune", "text": jd, "quality": "ok", "final": "keep",
           "status": "ok", "fingerprint": "n1", "url": "https://x.example/1"}
    keep, settled = script.prepare_new({"n1": dict(raw)}, {"Maxhealthcarecareers": "Max Healthcare"}, set())
    assert keep[0]["group_id"] == group_id("Maxhealthcarecareers", "Nurse - Delhi", jd)
    assert keep[0]["company"] == "Max Healthcare" and keep[0]["company_raw"] == "Maxhealthcarecareers"
    assert script.extra_meta(keep[0])["company_raw"] == "Maxhealthcarecareers" and "n1" in settled


def test_prepare_new_retries_failures_and_settles_the_dropped():
    base = {"company": "C", "title": "T", "url": "u"}
    results = {"a": dict(base, fingerprint="a", status="blocked:403", final="keep"),
               "b": dict(base, fingerprint="b", status="ok", final="drop"),
               "c": dict(base, fingerprint="c", status="expired:gone", final="keep")}
    keep, settled = script.prepare_new(results, {}, set())
    assert keep == [] and set(settled) == {"b", "c"}


def test_staffing_name_list_flags_but_does_not_hide_a_new_job():
    r = {"fingerprint": "a", "status": "ok", "final": "keep", "company": "Agency", "title": "Dev",
         "url": "https://x.example/1", "text": "Build things. " * 40, "quality": "ok"}
    keep, _ = script.prepare_new({"a": r}, {}, {"Agency"})
    assert "hidden_reason" not in script.extra_meta(keep[0])  # shown, not hidden


def test_new_row_has_rules_only_metadata_and_is_indian():
    r = {"fingerprint": "f" * 64, "status": "ok", "final": "keep", "company": "Acme", "title": "Engineer",
         "url": "https://acme.example/1", "location": "Pune, India", "text": "Build things in Java. " * 40, "quality": "ok",
         "gate_rule": "india_place"}
    keep, _ = script.prepare_new({r["fingerprint"]: r}, {}, set())
    row = script.to_row(keep[0])
    assert row["country_code"] == "IN" and row["group_id"] == keep[0]["group_id"]
    assert "schema_version" not in (row.get("structured_metadata") or {})  # enrichment v2 replaces it later


def test_read_day_last_record_wins_and_torn_lines_are_skipped(tmp_path):
    (tmp_path / "boards.jsonl").write_text('{"company":"A","error":"x"}\n{"company":"A","error":null,"jobs":1}\n{"comp')
    (tmp_path / "listings.jsonl").write_text('{"company":"A","fingerprint":"f"}\n{"cut')
    boards, listed, results = script.read_day(tmp_path)
    assert boards["A"]["error"] is None and listed == {"A": {"f"}} and results == {}


def test_known_round_trip(tmp_path):
    p = tmp_path / "known.tsv"
    p.write_text(script.known_line("f1", "Acme\tInc", "Dev - Pune") + "torn")
    known, roles = script.read_known(p)
    assert known == {"f1": "Acme Inc"} and roles["f1"] == script.role_key("Dev - Delhi")


def test_build_work_gates_only_new_urls(tmp_path):
    rows = [{"company": "A", "fingerprint": "old", "location": "Pune, India", "title": "T", "url": "u"},
            {"company": "A", "fingerprint": "new", "location": "Pune, India", "title": "T", "url": "u"},
            {"company": "A", "fingerprint": "far", "location": "Berlin, Germany", "title": "T", "url": "u"}]
    (tmp_path / "listings.jsonl").write_text("\n".join(json.dumps(r) for r in rows))
    c = script.build_work(tmp_path, {"old": "A"})
    work = [json.loads(l) for l in (tmp_path / "work" / "new.jsonl").read_text().splitlines()]
    assert [w["fingerprint"] for w in work] == ["new"] and work[0]["_gate"] == "keep" and c["gate_drop"] == 1


class Cur:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.log.append((sql, params))

    def fetchone(self):
        return (7,)


class Conn:
    def __init__(self):
        self.log = []

    def cursor(self):
        return Cur(self.log)

    def transaction(self):
        return Cur(self.log)


def test_execute_writes_closes_with_events_and_a_run_row_per_board():
    known = {"x1": "A", "x2": "A"}
    db = {fp: {"status": "active", "group_id": None} for fp in known}
    p = run({"A": {}}, {"A": {"x1"}}, known, db)
    c = Conn()
    fr.execute(c, p, {"A": ["x1", "x2"]}, {"A": 1}, {}, "2026-11-01")
    sql = [s for s, _ in c.log]
    assert any("job_status_events" in s and q == (["x2"], "u") for s, q in c.log)
    assert any("INSERT INTO company_boards" in s for s in sql) and any("INSERT INTO board_runs" in s for s in sql)
    assert any("DELETE FROM board_runs" in s for s in sql)


def test_country_follows_the_location_not_the_india_gate():
    base = {"fingerprint": "g" * 64, "status": "ok", "final": "keep", "company": "Acme", "title": "Engineer", "url": "https://acme.example/2",
            "text": "Build things in Java. " * 40, "quality": "ok", "gate_rule": "india_named"}
    assert script.to_row(dict(base, location="Memphis, TN, United States"))["country_code"] == "US"
    assert script.to_row(dict(base, location="Syria"))["country_code"] is None


def test_board_brake_lets_go_of_a_board_that_lists_fine_but_churned():
    # 100 active, the source lists 60 of them plus 200 new: a healthy listing, the 40 gone jobs are really gone (was held forever)
    listed = fps(60) | {f"n{i}" for i in range(200)}
    d = decide_board(st(last_listed=250), listed, fps(100), None, False, NOW)
    assert d.outcome == "clean" and d.close == fps(100) - fps(60)
    # same churn but the listing shrank to 60% of last run's: still held
    assert decide_board(st(last_listed=500), listed, fps(100), None, False, NOW).outcome == "board_brake"


def test_board_brake_trusts_a_listing_that_matches_the_providers_total_but_not_a_collapsed_one():
    listed = fps(40) | {f"n{i}" for i in range(60)}  # 100 listed (= the total), only 40 of the 100 active are in it
    assert decide_board(st(last_listed=100), listed, fps(100), None, False, NOW, complete=True).close == fps(100) - fps(40)
    assert decide_board(st(last_listed=100), listed, fps(100), None, False, NOW).outcome == "board_brake"
    # a board whose listing collapsed (Autodesk: 1 job, total 1) is not trusted even when it is "complete"
    assert decide_board(st(last_listed=300), fps(1), fps(100), None, False, NOW, complete=True).outcome != "clean"


def _portfolio_result(provider="consider", employer="Oolka"):
    jd = "Build backend services in Java. " * 20
    return {"company": "Lightspeed (portfolio)", "provider": provider, "title": "Backend Engineer", "text": jd, "quality": "ok",
            "final": "keep", "status": "ok", "fingerprint": "p1", "url": "https://x.example/p1",
            "listing": {"employer": employer, "company": "Lightspeed (portfolio)"}}


def test_portfolio_job_is_stored_under_its_employer_and_stays_on_the_board():
    keep, _ = script.prepare_new({"p1": _portfolio_result()}, {}, set())
    assert keep[0]["company"] == "Oolka" and keep[0]["company_raw"] == "Lightspeed (portfolio)"
    assert script.to_row(keep[0])["company"] == "Oolka"
    assert script.known_line("p1", keep[0].get("company_raw") or keep[0]["company"], "x").split("\t")[1] == "Lightspeed (portfolio)"


def test_employer_is_ignored_for_other_providers():
    keep, _ = script.prepare_new({"p1": _portfolio_result(provider="greenhouse")}, {}, set())
    assert keep[0]["company"] == "Lightspeed (portfolio)" and "company_raw" not in keep[0]


def test_age_expiry_is_off_at_zero_and_never_reopened():
    assert fr.expire_aged(None, 0) == 0
    assert "'a'" in fr._CLOSED_BY_US  # a board that still lists an age-expired job does not bring it back


def test_age_expiry_only_touches_aggregator_boards():
    assert "ats_provider = ANY(%s)" in fr._AGE_EXPIRE  # a company's own ATS listing an old date is left open
    assert "greenhouse" not in fr.AGE_EXPIRE_PROVIDERS and {"consider", "getro"} <= set(fr.AGE_EXPIRE_PROVIDERS)
