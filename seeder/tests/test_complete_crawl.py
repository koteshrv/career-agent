"""Completeness accounting (crawl_runs, coverage report) and tiered JD fetching."""
import json
import os
import sys
import tempfile
import types

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database.db import (
    CrawlRun, SeededJob, add_jd_requests, apply_jd_requests, init_db, iter_jobs_for_enrichment,
    promote_listed, upsert_job,
)
from database.geo import jd_tier
from scripts import coverage_report


def _db():
    path = os.path.join(tempfile.mkdtemp(), "t.db")
    return path, init_db(path)


def _job(fp, location, **kw):
    return {"fingerprint": fp, "company": "Acme", "title": "Engineer", "url": f"https://acme.example/{fp}",
            "location": location, **kw}


def test_jd_tier_rules():
    targets = {"US", "EMEA"}
    assert jd_tier("Bengaluru, India", targets) == 1
    assert jd_tier("Remote", targets, company_has_india=True) == 1   # no region, company hires in India
    assert jd_tier("Remote", targets) == 3                 # no region, no Indian listings: India gate drops it
    assert jd_tier("Remote - Worldwide", targets) == 1
    assert jd_tier("Remote, APAC", targets) == 1
    assert jd_tier("Austin, TX", targets) == 2             # onsite in a target country
    assert jd_tier("Remote (EMEA)", targets) == 2          # remote limited to a targeted region
    assert jd_tier("Remote (EMEA)", set()) == 3
    assert jd_tier("Berlin, Germany", targets) == 3
    assert jd_tier("2 Locations", targets) == 2            # cannot place it yet: fetched, judged on the JD
    assert jd_tier(None, targets) == 2


def test_new_tier3_listings_are_stored_not_fetched(monkeypatch):
    _, sf = _db()
    monkeypatch.setattr(runner, "_target_countries", {"US"})
    upsert_job(sf, {**_job("de-old", "Berlin, Germany"), "status": "discovered", "fetch_error": "uncertain:timeout"})
    jobs = [_job("in", "Pune, India"), _job("us", "Austin, TX"), _job("de", "Munich, Germany"), _job("de-old", "Berlin, Germany")]
    to_fetch = runner.split_by_tier(sf, jobs)
    assert [j["fingerprint"] for j in to_fetch] == ["in", "us", "de-old"]   # a stored row is fetched as before
    assert [j["jd_tier"] for j in to_fetch] == [1, 2, 3]
    with sf() as s:
        row = s.query(SeededJob).filter_by(fingerprint="de").one()
        assert (row.status, row.jd_tier, row.country_code, row.raw_description) == ("listed", 3, "DE", None)
    # 'listed' counts as stored, so the next discovery does not queue it again
    assert "de" in runner.get_existing_fingerprints(sf, ["de"])


def test_requests_and_new_targets_requeue_listed_rows(monkeypatch):
    _, sf = _db()
    monkeypatch.setattr(runner, "_target_countries", set())
    runner.split_by_tier(sf, [_job("de", "Munich, Germany"), _job("sg", "Singapore")])
    add_jd_requests(sf, ["de", "not-yet-stored"])
    assert apply_jd_requests(sf) == 1
    with sf() as s:
        assert s.query(SeededJob).filter_by(fingerprint="de").one().status == "discovered"
    assert apply_jd_requests(sf) == 0                       # fulfilled; the unknown one stays pending
    assert apply_jd_requests(sf, ["sg"]) == 1               # a request from the hosted API
    # a target-country change promotes rows already listed
    upsert_job(sf, {**_job("gb", "London, UK"), "status": "listed", "jd_tier": 3})
    assert promote_listed(sf, "Acme", lambda loc: jd_tier(loc, {"GB"})) == 1


def test_enrichment_puts_remote_open_to_india_with_india():
    _, sf = _db()
    for fp, loc, tier in (("us", "Austin, TX", 2), ("remote", "Remote", 1), ("in", "Pune, India", 1)):
        upsert_job(sf, {**_job(fp, loc), "status": "fetched", "jd_tier": tier, "raw_description": "x"})
    order = [r["fingerprint"] for chunk in iter_jobs_for_enrichment(sf, chunk=10) for r in chunk]
    assert order == ["in", "remote", "us"]


def test_bridge_completeness_reaches_crawl_runs_and_the_report(monkeypatch, capsys):
    path, sf = _db()
    out = {"provider": "workday", "jobs": [{"title": "a", "url": "u1"}], "raw_network_count": 1800,
           "total_reported": 2000, "truncated": False, "slices": 3}
    monkeypatch.setattr("subprocess.run", lambda *a, **k: types.SimpleNamespace(returncode=0, stdout=json.dumps(out), stderr=""))
    jobs = runner.scrape_provider_unfiltered({"company": "Acme", "provider": "workday"})
    assert jobs == out["jobs"] and (jobs.fetched, jobs.total_reported, jobs.slices) == (1800, 2000, 3)

    warn = runner.account_crawl(sf, {"company": "Acme", "provider": "workday"}, jobs, 12.0, True)
    assert warn == "Acme: fetched 1800 of 2000 reported (90%)"
    assert runner.account_crawl(sf, {"company": "Full", "provider": "lever"},
                                runner.BoardJobs([{}] * 5), 1.0, True) is None
    with sf() as s:
        assert s.query(CrawlRun).count() == 2

    assert coverage_report.main(["--db", path]) == 0
    printed = capsys.readouterr().out
    assert "Acme" in printed and "90%" in printed and "Full" not in printed


def test_target_countries_env_wins_and_missing_endpoints_are_tolerated(monkeypatch):
    monkeypatch.setenv("SEEDER_TARGET_COUNTRIES", "us, gb")
    assert runner.target_countries(refresh=True) == {"US", "GB"}
    monkeypatch.delenv("SEEDER_TARGET_COUNTRIES")
    monkeypatch.setenv("NODE_API_KEY", "k")
    monkeypatch.setattr(runner.httpx, "get", lambda *a, **k: types.SimpleNamespace(status_code=404))
    assert runner.remote_jd_requests("http://api.test") == []
    assert runner.target_countries("http://api.test", refresh=True) == {"IN"}   # the shipped file: India only
    monkeypatch.setattr(runner, "_target_countries", None)


def test_a_fetched_job_keeps_its_tier():
    _, sf = _db()
    job = {**_job("in", "Pune, India"), "jd_tier": 1}
    assert runner.save_fetch_result(sf, job, "A long enough JD " * 20, "active") == "ok"
    with sf() as s:
        assert s.query(SeededJob).filter_by(fingerprint="in").one().jd_tier == 1
