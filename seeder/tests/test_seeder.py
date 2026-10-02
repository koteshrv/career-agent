"""
Checks for the seeder's own logic. No network, no framework needed:
    python tests/test_seeder.py        (also collected by pytest)
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database.db import SeededJob, get_db_stats, get_unpushed_jobs, init_db, record_company_sightings, upsert_job
from fetcher.jd_fetcher import canonicalize_url, compute_job_fingerprint


def _db():
    return init_db(os.path.join(tempfile.mkdtemp(), "t.db"))


def _job(fp, company="Acme", status="enriched"):
    return {"fingerprint": fp, "company": company, "title": f"Engineer {fp}", "url": f"https://acme.example/jobs/{fp}",
            "location": "Pune, India", "raw_description": "x" * 200, "cleaned_description": "y" * 200,
            "structured_metadata": {"remote_policy": "hybrid"}, "status": status}


def test_canonicalize_keeps_what_identifies_a_job():
    c = canonicalize_url
    # Tracking parameters, plain anchors and trailing slashes go.
    assert c("https://x.example/jobs/1/?utm_source=li&gh_src=1&source=x#apply") == "https://x.example/jobs/1"
    # A route-style fragment, jobId, and a blank-valued key are the job's identity.
    assert c("https://a.ripplehire.com/candidate/?token=t#detail/job/12") != c("https://a.ripplehire.com/candidate/?token=t#detail/job/13")
    assert c("https://careers.example.com/JobDetail?jobId=1") != c("https://careers.example.com/JobDetail?jobId=2")
    assert c("https://www.example.com/jd?src%3Dcareers%26p%3DAAA") != c("https://www.example.com/jd?src%3Dcareers%26p%3DBBB")
    assert compute_job_fingerprint("https://a.example/c/?token=t#detail/job/1", "Manager") != \
        compute_job_fingerprint("https://a.example/c/?token=t#detail/job/2", "Manager")


def test_job_closes_after_consecutive_misses_and_reopens():
    sf = _db()
    for fp in ("a", "b", "c"):
        upsert_job(sf, _job(fp))
    upsert_job(sf, _job("z", company="OtherCo"))

    assert record_company_sightings(sf, "Acme", {"a", "b"}, close_after=2) == {"closed": 0, "reopened": 0}
    assert record_company_sightings(sf, "Acme", {"a", "b", "c"}, close_after=2) == {"closed": 0, "reopened": 0}  # c came back: counter resets
    record_company_sightings(sf, "Acme", {"a", "b"}, close_after=2)
    assert record_company_sightings(sf, "Acme", {"a", "b"}, close_after=2) == {"closed": 1, "reopened": 0}
    assert get_db_stats(sf)["closed"] == 1
    assert record_company_sightings(sf, "Acme", {"a", "b", "c"}, close_after=2) == {"closed": 0, "reopened": 1}
    with sf() as s:  # another company's rows are never touched
        assert s.query(SeededJob).filter(SeededJob.company == "OtherCo").one().missed_runs in (0, None)


def test_failed_push_stays_queued_and_is_retried():
    sf = _db()
    for fp in ("a", "b", "c"):
        upsert_job(sf, _job(fp))
    upsert_job(sf, _job("f", status="fetched"))  # not enriched yet: never pushed
    sent = []
    original = runner.push_jobs_to_central_api
    try:
        runner.push_jobs_to_central_api = lambda jobs, api_url: False
        assert runner.push_pending_jobs(sf, "https://api.example") == {"pushed": 0, "failed": 3}
        assert len(get_unpushed_jobs(sf)) == 3

        runner.push_jobs_to_central_api = lambda jobs, api_url: sent.extend(jobs) or True
        assert runner.push_pending_jobs(sf, "https://api.example", batch_size=2) == {"pushed": 3, "failed": 0}
        assert runner.push_pending_jobs(sf, "https://api.example") == {"pushed": 0, "failed": 0}  # nothing sent twice
    finally:
        runner.push_jobs_to_central_api = original
    assert sorted(r["job_fingerprint"] for r in sent) == ["a", "b", "c"]
    assert sent[0]["structured_metadata"] == {"remote_policy": "hybrid"} and sent[0]["country_code"] == "IN"
    assert get_db_stats(sf)["pushed"] == 3


def test_closed_jobs_are_not_pushed():
    sf = _db()
    upsert_job(sf, _job("a"))
    record_company_sightings(sf, "Acme", {"other"}, close_after=1)
    assert get_unpushed_jobs(sf) == []


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
