"""
Checks for the seeder's own logic. No network, no framework needed:
    python tests/test_seeder.py        (also collected by pytest)

With TEST_DATABASE_URL set to an empty Postgres that has career-agent-api's
schema, the Postgres write path is exercised too; otherwise that test is skipped.
"""
import asyncio
import contextlib
import io
import json
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database import pg
from database.db import (
    SeededJob, get_db_stats, get_unpushed_jobs, init_db, record_company_run, get_company_runs,
    record_company_sightings, upsert_job,
)
import time
from fetcher import jd_fetcher
from fetcher.fingerprint import canonicalize_url, compute_job_fingerprint

HERE = os.path.dirname(__file__)


def _db():
    return init_db(os.path.join(tempfile.mkdtemp(), "t.db"))


def _job(fp, company="Acme", status="enriched"):
    return {"fingerprint": fp, "company": company, "title": f"Engineer {fp}", "url": f"https://acme.example/jobs/{fp}",
            "location": "Pune, India", "raw_description": "x" * 200, "cleaned_description": "y" * 200,
            "structured_metadata": {"remote_policy": "hybrid"}, "status": status, "ats_provider": "greenhouse"}


def _age(sf, hours):
    """Pretend every row was last seen `hours` ago."""
    with sf() as s:
        s.query(SeededJob).update({SeededJob.last_seen_at: datetime.now(timezone.utc) - timedelta(hours=hours)})
        s.commit()


def test_fingerprint_matches_shared_vectors():
    doc = json.load(open(os.path.join(HERE, "fingerprint-vectors.json")))
    assert len(doc["vectors"]) >= 20
    for v in doc["vectors"]:
        assert canonicalize_url(v["input"]) == v["canonical"], v["input"]
        assert compute_job_fingerprint(v["input"]) == v["fingerprint"], v["input"]


def test_closure_needs_both_runs_and_hours():
    sf = _db()
    for fp in ("a", "b", "c"):
        upsert_job(sf, _job(fp))
    upsert_job(sf, _job("z", company="OtherCo"))

    # Seen moments ago: two misses in quick succession (an hourly schedule) close nothing.
    record_company_sightings(sf, "Acme", {"a", "b"}, close_after_runs=2, close_after_hours=24)
    assert record_company_sightings(sf, "Acme", {"a", "b"}, close_after_runs=2, close_after_hours=24) == {"closed": 0, "reopened": 0}

    # Last seen 30 hours ago and missed again: closes.
    _age(sf, 30)
    assert record_company_sightings(sf, "Acme", {"a", "b"}, close_after_runs=2, close_after_hours=24) == {"closed": 1, "reopened": 0}
    assert get_db_stats(sf)["closed"] == 1
    assert record_company_sightings(sf, "Acme", {"a", "b", "c"}) == {"closed": 0, "reopened": 1}
    with sf() as s:  # another company's rows are never touched
        assert s.query(SeededJob).filter(SeededJob.company == "OtherCo").one().missed_runs in (0, None)


def test_old_but_single_miss_does_not_close():
    sf = _db()
    upsert_job(sf, _job("a"))
    _age(sf, 100)
    assert record_company_sightings(sf, "Acme", {"other"}, close_after_runs=2, close_after_hours=24) == {"closed": 0, "reopened": 0}


def test_failed_push_stays_queued_and_is_retried():
    os.environ.pop("DATABASE_URL", None)  # API path
    sf = _db()
    for fp in ("a", "b", "c"):
        upsert_job(sf, _job(fp))
    upsert_job(sf, _job("f", status="fetched"))  # not enriched yet: never pushed
    sent = []
    original = runner.push_jobs_to_central_api
    try:
        runner.push_jobs_to_central_api = lambda jobs, api_url: False
        assert runner.push_pending_jobs(sf, "https://api.example")["failed"] == 3
        assert len(get_unpushed_jobs(sf)) == 3

        runner.push_jobs_to_central_api = lambda jobs, api_url: sent.extend(jobs) or True
        assert runner.push_pending_jobs(sf, "https://api.example", batch_size=2)["pushed"] == 3
        assert runner.push_pending_jobs(sf, "https://api.example")["pushed"] == 0  # nothing sent twice
    finally:
        runner.push_jobs_to_central_api = original
    assert sorted(r["job_fingerprint"] for r in sent) == ["a", "b", "c"]
    assert sent[0]["structured_metadata"] == {"remote_policy": "hybrid", "rules": {"v": 1}} and sent[0]["country_code"] == "IN"
    assert get_db_stats(sf)["pushed"] == 3


def test_raw_description_is_pushed_when_cleaning_left_nothing():
    """~3.3% of enriched rows have an empty cleaned_description; the raw JD is
    then the only description there is and must not be dropped on push."""
    os.environ.pop("DATABASE_URL", None)
    sf = _db()
    upsert_job(sf, {**_job("a"), "cleaned_description": None, "raw_description": "RAW JD \u20ac" * 50})
    sent = []
    original = runner.push_jobs_to_central_api
    try:
        runner.push_jobs_to_central_api = lambda jobs, api_url: sent.extend(jobs) or True
        runner.push_pending_jobs(sf, "https://api.example")
    finally:
        runner.push_jobs_to_central_api = original
    assert sent[0]["raw_description"] == "RAW JD \u20ac" * 50
    assert sent[0]["raw_description"] == sent[0]["description_raw"]
    assert sent[0]["cleaned_description"].startswith("RAW JD")
    # the 63 KB cap still holds and never splits a multi-byte character
    assert runner._cap_utf8("\u20ac" * 40_000) == "\u20ac" * 21_000


def test_push_reads_the_queue_one_page_at_a_time():
    """The whole unpushed queue used to be materialised before the first push (and
    before pg.connect()); it grows every run while the central store is down."""
    os.environ.pop("DATABASE_URL", None)
    sf = _db()
    for fp in ("a", "b", "c", "d", "e"):
        upsert_job(sf, _job(fp))
    pages, sizes = [], []
    original_get, original_push = runner.get_unpushed_jobs, runner.push_jobs_to_central_api
    try:
        def spy(session_factory, limit=None, after_id=0):
            rows = original_get(session_factory, limit=limit, after_id=after_id)
            pages.append((limit, after_id, len(rows)))
            return rows
        runner.get_unpushed_jobs = spy
        runner.push_jobs_to_central_api = lambda jobs, api_url: sizes.append(len(jobs)) or True
        assert runner.push_pending_jobs(sf, "https://api.example", batch_size=2)["pushed"] == 5
    finally:
        runner.get_unpushed_jobs, runner.push_jobs_to_central_api = original_get, original_push
    assert sizes == [2, 2, 1] and all(limit == 2 for limit, _, _ in pages)
    assert [n for _, _, n in pages] == [2, 2, 1, 0]  # never more than one batch in memory
    assert [after for _, after, _ in pages] == sorted(after for _, after, _ in pages)  # keyed on id
    assert get_unpushed_jobs(sf) == []


def test_push_sends_the_raw_jd_not_the_ai_summary():
    """raw_description used to be filled from cleaned_description, so the central
    store received the AI's ~20%-length summary instead of the scraped JD."""
    os.environ.pop("DATABASE_URL", None)
    sf = _db()
    upsert_job(sf, {**_job("a"), "raw_description": "FULL JD " * 500, "cleaned_description": "# short summary"})
    sent = []
    original = runner.push_jobs_to_central_api
    try:
        runner.push_jobs_to_central_api = lambda jobs, api_url: sent.extend(jobs) or True
        runner.push_pending_jobs(sf, "https://api.example")
    finally:
        runner.push_jobs_to_central_api = original
    assert sent[0]["raw_description"] == "FULL JD " * 500 == sent[0]["description_raw"]
    assert sent[0]["cleaned_description"] != "# short summary"  # re-rendered from the raw JD


def test_sync_only_reports_what_it_did_on_stdout():
    """The console log handler is CRITICAL-only, so --sync-only used to print
    nothing and look like a no-op."""
    os.environ.pop("DATABASE_URL", None)
    db_path = os.path.join(tempfile.mkdtemp(), "t.db")
    sf = init_db(db_path)
    for fp in ("a", "b"):
        upsert_job(sf, _job(fp))
    original = runner.push_jobs_to_central_api
    out = io.StringIO()
    try:
        runner.push_jobs_to_central_api = lambda jobs, api_url: True
        with contextlib.redirect_stdout(out):
            asyncio.run(runner.run_seeder_async(
                limit_companies=None, max_jobs=None, company_filter=None, concurrency=1,
                min_domain_delay=0.0, no_push=False, api_url="https://api.example",
                db_path=db_path, sync_only=True,
            ))
    finally:
        runner.push_jobs_to_central_api = original
    printed = out.getvalue()
    assert "pushed=2" in printed and "failed=0" in printed
    assert str(runner._log_file) in printed


def test_closed_jobs_are_not_pushed():
    sf = _db()
    upsert_job(sf, _job("a"))
    _age(sf, 30)
    record_company_sightings(sf, "Acme", {"other"}, close_after_runs=1, close_after_hours=24)
    assert get_unpushed_jobs(sf) == []


def test_page_closed_job_stays_closed_while_listed():
    sf = _db()
    upsert_job(sf, _job("a"))
    upsert_job(sf, {"fingerprint": "a", "status": "expired", "raw_description": ""})
    with sf() as s:
        r = s.query(SeededJob).one()
        assert r.status == "expired" and r.closed_at is not None and r.raw_description == "x" * 200
    assert record_company_sightings(sf, "Acme", {"a"}) == {"closed": 0, "reopened": 0}
    with sf() as s:
        assert s.query(SeededJob).one().closed_at is not None


def test_postgres_params_are_bounded_and_clean():
    row = {"fingerprint": "f" * 64, "company": "Acme\x00", "title": "T" * 900, "location": None,
           "url": "https://jobs.lever.co/acme/1", "ats_provider": None, "workplace": "Hybrid",
           "country_code": "in", "raw_description": "a\x00b" * 40_000, "cleaned_description": None,
           "structured_metadata": {"remote_policy": "remote", "note": "x\u0000y"}}
    p = pg.to_params(row)
    assert p["company"] == "Acme" and len(p["title"]) == 512 and "\x00" not in p["raw_description"]
    assert len(p["raw_description"]) == pg.MAX_TEXT and p["content_hash"]
    # workplace_type comes from the column upsert_job normalised, not from the
    # AI's raw remote_policy (which is where the junk values came from).
    assert p["ats_provider"] == "lever" and p["workplace_type"] == "hybrid" and p["country_code"] == "IN"
    assert "\\u0000" not in p["structured_metadata"]
    assert pg.to_params({**row, "country_code": "India", "structured_metadata": {}})["country_code"] is None


def test_scheduled_run_skips_heavy_boards_off_slot():
    sf = _db()
    record_company_run(sf, "Big", 9000, 30, True)       # heavy by size
    record_company_run(sf, "Slow", 50, 120, True)       # heavy by time
    record_company_run(sf, "Small", 40, 2, True)
    record_company_run(sf, "Small", 0, 3, False)        # a failed run keeps the last good count
    runs = get_company_runs(sf)
    assert runs["Small"]["jobs_found"] == 40 and runs["Small"]["ok"] is False
    targets = [{"company": c} for c in ("Big", "Slow", "Small", "New")]
    pick = lambda hour: [t["company"] for t in runner.select_scheduled_targets(targets, runs, datetime(2026, 1, 1, hour))]
    assert pick(5) == ["Small", "New"]
    assert pick(8) == ["Big", "Slow", "Small", "New"]


def test_api_calls_carry_the_node_key():
    """Every central-API POST must send x-api-key, or the API 401s every push."""
    import httpx
    seen = {}

    class FakeClient:
        def __init__(self, *a, **kw): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def post(self, url, json=None, headers=None):
            seen[url.rsplit("/", 1)[-1]] = headers or {}
            return httpx.Response(200, json={})

    real, os.environ["CAREERAGENT_API_KEY"] = httpx.Client, "sekrit"
    try:
        httpx.Client = FakeClient
        runner.check_remote_fingerprints(["a"], "https://api.example")
        runner.push_jobs_to_central_api([{"job_fingerprint": "a"}], "https://api.example")
    finally:
        httpx.Client = real
        os.environ.pop("CAREERAGENT_API_KEY", None)
    assert seen["check"]["x-api-key"] == "sekrit"
    assert seen["jobs"]["x-api-key"] == "sekrit"
    assert runner._api_headers() == {}  # unset key sends no header at all


def test_postgres_round_trip():
    dsn = os.environ.get("TEST_DATABASE_URL")
    if not dsn:
        print("skip test_postgres_round_trip (TEST_DATABASE_URL not set)")
        return
    os.environ["DATABASE_URL"] = dsn
    fps = [f"{i:064x}" for i in range(3)]
    try:
        sf = _db()
        for fp in fps:
            upsert_job(sf, _job(fp))
        assert runner.push_pending_jobs(sf, "unused")["pushed"] == 3
        _age(sf, 30)
        record_company_sightings(sf, "Acme", set(fps[:2]))
        record_company_sightings(sf, "Acme", set(fps[:2]))
        assert runner.push_pending_jobs(sf, "unused")["expired"] == 1
        with pg.connect() as conn:
            rows = dict(conn.execute("SELECT job_fingerprint, status FROM jobs WHERE job_fingerprint = ANY(%s)", (fps,)).fetchall())
        assert rows == {fps[0]: "active", fps[1]: "active", fps[2]: "expired"}
    finally:
        os.environ.pop("DATABASE_URL", None)
        cleanup = os.environ.get("TEST_DATABASE_ADMIN_URL")
        if cleanup:
            import psycopg
            with psycopg.connect(cleanup, autocommit=True) as conn:
                conn.execute("DELETE FROM jobs WHERE job_fingerprint = ANY(%s)", (fps,))



def test_domain_limiter_defaults_to_two_and_reads_the_env():
    assert runner.DomainRateLimiter().max_domain_concurrency == 2
    os.environ["SEEDER_DOMAIN_CONCURRENCY"] = "4"
    try:
        assert runner.DomainRateLimiter().max_domain_concurrency == 4
        os.environ["SEEDER_DOMAIN_CONCURRENCY"] = "nonsense"
        assert runner.DomainRateLimiter().max_domain_concurrency == 2
    finally:
        os.environ.pop("SEEDER_DOMAIN_CONCURRENCY", None)
    assert runner.DomainRateLimiter(max_domain_concurrency=1).max_domain_concurrency == 1


def test_a_browser_render_is_charged_more_than_one_slot():
    async def reserved(slots):
        rl = runner.DomainRateLimiter(min_delay_seconds=0.05, jitter_ratio=0.0)
        await rl.wait("https://jobs.acme.com/1", slots=slots)
        return rl.scheduled_times["jobs.acme.com"] - time.monotonic()
    one = asyncio.run(reserved(1))
    five = asyncio.run(reserved(5))
    assert one < 0.06, one
    assert five - one >= 0.19, (one, five)  # 4 extra slots * 0.05s


def test_a_throttled_domain_is_pushed_back_not_retried_flat():
    async def waited():
        rl = runner.DomainRateLimiter(min_delay_seconds=0.01, jitter_ratio=0.0)
        url = "https://jobs.acme.com/1"
        rl.penalize(url, 0.4)
        t0 = time.monotonic()
        await rl.wait(url)
        return time.monotonic() - t0
    assert asyncio.run(waited()) >= 0.35

    rl = runner.DomainRateLimiter(min_delay_seconds=0.01, jitter_ratio=0.0)
    rl.penalize("https://h/1", 30)
    rl.penalize("https://h/1", 2)  # a smaller penalty never shortens a longer one
    assert rl.scheduled_times["h"] - time.monotonic() > 25
    rl.penalize("", 10)
    rl.penalize("https://other/1", 0)
    assert "other" not in rl.scheduled_times and "default" not in rl.scheduled_times


def test_job_worker_survives_an_unhandled_error_and_never_hangs_the_queue():
    """A raising fetch used to kill the worker silently and leak an un-task_done
    item, so queue.join() blocked forever once every worker had died."""
    sf = _db()
    fps = [f"{i:064x}" for i in (1, 2)]

    async def boom(*a, **kw):
        raise RuntimeError("database is locked")

    async def run():
        q = asyncio.Queue()
        for fp in fps:
            await q.put({"fingerprint": fp, "company": "Acme", "title": "Dev",
                         "url": "https://jobs.acme.example/1", "provider": "greenhouse"})
        await q.put(None)
        worker = asyncio.create_task(runner.job_worker(
            1, q, runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0), sf,
            None, None, [], len(fps), {"done": 0}, asyncio.Lock(), mode="fetch_only",
        ))
        await asyncio.wait_for(q.join(), timeout=5)   # the bug: this never returned
        await asyncio.wait_for(worker, timeout=5)

    real = runner.fetch_jd_two_tier
    runner.fetch_jd_two_tier = boom
    try:
        asyncio.run(run())
    finally:
        runner.fetch_jd_two_tier = real

    with sf() as sess:
        rows = {r.fingerprint: (r.status, r.fetch_error) for r in sess.query(SeededJob).all()}
    assert len(rows) == 2, rows
    assert all(st == "discovered" and err == "error" for st, err in rows.values()), rows



def test_repeated_429s_back_off_exponentially_and_reset_on_success():
    rl = runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0)
    url = "https://jobs.acme.com/1"
    for expected in (2, 4, 8):
        rl.penalize(url, 2)
        assert abs(rl.scheduled_times["jobs.acme.com"] - time.monotonic() - expected) < 0.5
    for _ in range(10):
        rl.penalize(url, 60)
    assert rl.scheduled_times["jobs.acme.com"] - time.monotonic() <= runner.MAX_THROTTLE_BACKOFF + 0.5
    rl.record_result(url, "active")
    assert "jobs.acme.com" not in rl.throttle_hits


def test_domain_breaker_trips_on_consecutive_hard_failures_only():
    rl = runner.DomainRateLimiter(min_delay_seconds=0.0)
    rl.trip_after = 3
    url = "https://careers.acme.com/job/1"
    for liveness in ("blocked:403", "uncertain:timeout"):
        rl.record_result(url, liveness)
    rl.record_result(url, "throttled:5")       # a throttle is neither a hit nor a reset
    rl.record_result(url, "uncertain:network")  # nor a quick network blip
    assert not rl.tripped(url)
    rl.record_result(url, "blocked:waf")
    assert rl.tripped(url) and not rl.tripped("https://other.com/1")
    rl.record_result(url, "bad:nav_only")       # the host answered: reset
    assert not rl.tripped(url)


def _run_worker(jobs, fake_fetch, limiter=None):
    sf = _db()

    async def go():
        q = asyncio.Queue()
        for j in jobs:
            await q.put(j)
        await q.put(None)
        await runner.job_worker(
            1, q, limiter or runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0), sf,
            None, None, [], len(jobs), {"done": 0}, asyncio.Lock(), mode="fetch_only",
        )

    real = runner.fetch_jd_two_tier
    runner.fetch_jd_two_tier = fake_fetch
    try:
        asyncio.run(go())
    finally:
        runner.fetch_jd_two_tier = real
    with sf() as s:
        return {r.fingerprint: (r.status, r.fetch_error, r.raw_description) for r in s.query(SeededJob).all()}


def _wjob(n, **kw):
    return {"fingerprint": f"{n:064x}", "company": "Acme", "title": "Data Engineer",
            "url": f"https://jobs.acme.example/{n}", "provider": "greenhouse", "location": "Pune, India", **kw}


GOOD_CARD = ("About the role: you will build data pipelines and services with the platform team. "
             "Requirements: 3+ years of Python, experience with Spark, a bachelor's degree. ") * 3


def test_worker_retries_quick_failures_but_not_timeouts():
    calls = []

    async def fake(url, **kw):
        calls.append(url)
        return None, ("uncertain:timeout" if url.endswith("/1") else "uncertain:network")

    rows = _run_worker([_wjob(1), _wjob(2)], fake)
    assert calls.count("https://jobs.acme.example/1") == 1
    assert calls.count("https://jobs.acme.example/2") == 2
    assert rows[f"{1:064x}"][:2] == ("discovered", "uncertain:timeout")


def test_tripped_domain_is_left_untouched_for_the_next_run():
    calls = []

    async def fake(url, **kw):
        calls.append(url)
        return None, "blocked:403"

    rl = runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0)
    rl.trip_after = 2
    rows = _run_worker([_wjob(n) for n in range(1, 6)], fake, rl)
    assert len(calls) == 2
    assert len(rows) == 2 and all(r[1] == "blocked:403" for r in rows.values())


def test_inline_card_is_decoded_not_refetched_and_long_cards_are_not_truncated():
    calls = []

    async def fake(url, **kw):
        calls.append(url)
        return GOOD_CARD + " (fetched)", "active"

    escaped = GOOD_CARD.replace("About the role:", "&lt;p&gt;About the role:&lt;/p&gt;&lt;p&gt;") + "&lt;/p&gt;"
    long_card = GOOD_CARD * 8                              # ~5.3k chars: a complete inline JD
    capped = (GOOD_CARD * 20)[:runner.DESCRIPTION_CAP - 3]  # cut at the provider cap
    rows = _run_worker([_wjob(1, description=escaped), _wjob(2, description=long_card),
                        _wjob(3, description=capped)], fake)
    assert calls == ["https://jobs.acme.example/3"]
    assert rows[f"{1:064x}"][0] == "fetched" and "&lt;" not in rows[f"{1:064x}"][2]
    assert rows[f"{1:064x}"][2].startswith("About the role:")
    assert rows[f"{2:064x}"][2] == long_card
    assert rows[f"{3:064x}"][2].endswith("(fetched)")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
