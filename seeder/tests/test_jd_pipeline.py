"""
JSON-LD-first parsing, raw payload storage + reclean, the quality report, the
canary's offline mode, fetch-queue priority and evergreen-slot sampling.
No network, no browser, no node.
"""
import asyncio
import json
import os
import sqlite3
import sys
import tempfile
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database import db as dbm
from database.db import JobRaw, SeededJob, get_jobs_to_refetch, init_db, prune_raw, upsert_job
from fetcher import jd_fetcher as jf
from scripts import jd_canary, jd_report, reclean

GOOD = ("About the role: you will build data pipelines and services with the platform team. "
        "Requirements: 3+ years of Python, experience with Spark, a bachelor's degree. ") * 4


def _page(*blocks, body="<p>Apply now</p>"):
    tags = "".join(f'<script type="application/ld+json">{b}</script>' for b in blocks)
    return f"<html><head>{tags}</head><body><main>{body}</main></body></html>"


def _posting(desc, **kw):
    return {"@type": "JobPosting", "title": "Data Engineer", "description": desc, **kw}


# --- JSON-LD ------------------------------------------------------------------

def test_jsonld_graph_multiple_tags_and_entities():
    escaped = GOOD.replace("About the role:", "&lt;p&gt;About the role: it&amp;#39;s&lt;/p&gt;&lt;ul&gt;&lt;li&gt;") + "&lt;/li&gt;&lt;/ul&gt;"
    html = _page(
        "{not json",                                                      # broken tag is skipped
        json.dumps({"@context": "https://schema.org", "@type": "Organization", "name": "Acme"}),
        json.dumps({"@graph": [{"@type": "WebPage"},
                               _posting(escaped, datePosted="2026-09-01", validThrough="2099-01-01T00:00:00Z")]}),
    )
    r = jf.parse_html_jd(html)
    assert r["tier"] == "jsonld" and r["date_posted"] == "2026-09-01" and r["valid_through"] == "2099-01-01T00:00:00Z"
    assert not r["closed"]
    assert r["text"].startswith("About the role: it's") and "&lt;" not in r["text"] and "<" not in r["text"]
    # @type as a list, top-level list of items
    r = jf.parse_html_jd(_page(json.dumps([{"@type": "BreadcrumbList"}, _posting(GOOD) | {"@type": ["JobPosting", "Thing"]}])))
    assert r["tier"] == "jsonld" and "Requirements" in r["text"]


def test_jsonld_failing_assess_falls_back_to_page_text():
    html = _page(json.dumps(_posting("Join us! Apply today.")), body=f'<div class="job-description">{GOOD}</div>')
    r = jf.parse_html_jd(html)
    assert r["tier"] == "http" and "Requirements" in r["text"]
    assert jf.parse_html_jd("<html><body><main>nothing</main></body></html>")["posting"] is None


def test_valid_through_in_the_past_is_a_closure():
    now = datetime(2026, 10, 18, tzinfo=timezone.utc)
    assert jf.ld_expired("2026-10-10", now)
    assert not jf.ld_expired("2026-10-17", now)             # within the day of grace
    assert not jf.ld_expired("not a date", now) and not jf.ld_expired(None, now)
    page = _page(json.dumps(_posting(GOOD, validThrough="2020-01-01")))

    class Resp:
        status_code, headers, history, url, text = 200, {}, [], "https://jobs.acme.example/1", page

    class Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url): return Resp()

    import httpx
    real = httpx.AsyncClient
    httpx.AsyncClient = lambda **kw: Client()
    try:
        info = {}
        assert asyncio.run(jf.fetch_jd_http("https://jobs.acme.example/1", info=info)) == (None, "expired")
        assert info["valid_through"] == "2020-01-01" and info["tier"] == "jsonld"
        Resp.text = _page(json.dumps(_posting(GOOD, datePosted="2026-10-01")))
        info = {}
        text, status = asyncio.run(jf.fetch_jd_http("https://jobs.acme.example/1", info=info))
        assert status == "active" and "Requirements" in text
        assert info["content_type"] == "application/ld+json" and json.loads(info["payload"])["datePosted"] == "2026-10-01"
        assert jf.text_from_raw(info["content_type"], info["payload"]) == text
    finally:
        httpx.AsyncClient = real


def test_two_tier_info_names_the_source_of_the_returned_text():
    async def detail(url, company=None, title="", ats_provider=None, info=None):
        info.update(tier="detail", content_type="application/json", payload='{"text": "Loading..."}')
        return {"text": "Loading...", "via": "x"}

    async def http(url, timeout=15.0, info=None):
        info.update(tier="jsonld", content_type="application/ld+json", payload="{}", date_posted="2026-10-01")
        return GOOD, "active"

    saved = jf.fetch_jd_detail, jf.fetch_jd_http
    jf.fetch_jd_detail, jf.fetch_jd_http = detail, http
    try:
        info = {}
        assert asyncio.run(jf.fetch_jd_two_tier("https://careers.acme.example/1", info=info))[1] == "active"
        assert info["tier"] == "jsonld" and info["date_posted"] == "2026-10-01"
    finally:
        jf.fetch_jd_detail, jf.fetch_jd_http = saved


# --- raw storage + reclean ----------------------------------------------------

def _tmpdb():
    path = os.path.join(tempfile.mkdtemp(), "t.db")
    return path, init_db(path)


def _rec(fp, **kw):
    return {"fingerprint": fp, "company": "Acme", "title": "Data Engineer", "url": f"https://acme.example/{fp}",
            "location": "Pune, India", "status": "fetched", **kw}


def test_raw_payload_is_compressed_one_per_job_and_bounded():
    path, sf = _tmpdb()
    upsert_job(sf, _rec("a", raw_description=GOOD, raw={"tier": "http", "content_type": "text/html", "payload": "<p>1</p>" * 100}))
    upsert_job(sf, _rec("a", raw_description=GOOD, raw={"tier": "jsonld", "content_type": "application/ld+json",
                                                         "payload": "{}", "latency_ms": 12}))
    with sf() as s:
        rows = s.query(JobRaw).all()
        assert len(rows) == 1 and rows[0].tier == "jsonld" and rows[0].latency_ms == 12
        assert dbm.unpack_raw(rows[0].raw_blob) == "{}"
    old = dbm.RAW_MAX_KB
    dbm.RAW_MAX_KB = 1
    try:
        assert dbm.pack_raw(os.urandom(4000).hex()) is None   # incompressible and over 1 KiB: not stored
    finally:
        dbm.RAW_MAX_KB = old
    with sf() as s:
        s.query(JobRaw).update({JobRaw.fetched_at: datetime.now(timezone.utc) - timedelta(days=40)})
        s.commit()
    assert prune_raw(sf, 0) == 0 and prune_raw(sf, 30) == 1


def test_reclean_improves_only_and_dry_run_writes_nothing():
    path, sf = _tmpdb()
    escaped = "&lt;p&gt;" + GOOD + "&lt;/p&gt;"
    upsert_job(sf, _rec("esc", raw_description=escaped))
    upsert_job(sf, _rec("good", raw_description=GOOD))
    upsert_job(sf, _rec("junk", raw_description="Loading..."))                      # no blob, can't improve
    upsert_job(sf, _rec("blob", raw_description="Loading..."))
    upsert_job(sf, {**_rec("blob"), "status": None, "fetch_error": "bad:loading_shell",
                    "raw": {"tier": "jsonld", "content_type": "application/ld+json",
                            "payload": json.dumps(_posting("<p>" + GOOD + "</p>"))}})
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE job_status_events (id INTEGER PRIMARY KEY, job_id INTEGER, from_status TEXT, "
                "to_status TEXT, at TEXT)")
    con.commit()
    before = dict(con.execute("SELECT fingerprint, raw_description FROM seeded_jobs"))

    ro = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    out = reclean.reclean(ro, apply=False)
    ro.close()
    assert out["fixed"] == {"escaped_html": 1, "loading_shell": 1} and out["moves"] == {"discovered->fetched": 1}
    assert dict(con.execute("SELECT fingerprint, raw_description FROM seeded_jobs")) == before

    out = reclean.reclean(con, reasons=["escaped_html"], apply=True)
    assert out["fixed"] == {"escaped_html": 1}
    rows = {r[0]: r[1:] for r in con.execute("SELECT fingerprint, raw_description, status, pushed_at FROM seeded_jobs")}
    assert rows["esc"][0].startswith("About the role") and rows["blob"][0] == "Loading..."

    out = reclean.reclean(con, apply=True)
    rows = {r[0]: r[1:] for r in con.execute("SELECT fingerprint, raw_description, status, fetch_error FROM seeded_jobs")}
    assert rows["blob"][1] == "fetched" and rows["blob"][2] is None and rows["blob"][0].startswith("About the role")
    assert rows["good"][0] == GOOD and rows["junk"][0] == "Loading..."
    assert con.execute("SELECT from_status, to_status FROM job_status_events").fetchall() == [("discovered", "fetched")]
    assert sum(reclean.reclean(con, apply=True)["fixed"].values()) == 0          # idempotent


# --- report / canary ----------------------------------------------------------

def test_report_aggregates_tiers_pass_rate_reasons_latency():
    rows = [
        {"provider": "greenhouse", "url": "https://boards.greenhouse.io/a/1", "status": "fetched", "has_text": 1, "tier": "inline"},
        {"provider": "greenhouse", "url": "https://boards.greenhouse.io/a/2", "status": "fetched", "has_text": 1, "tier": "jsonld", "latency_ms": 100},
        {"provider": "greenhouse", "url": "https://boards.greenhouse.io/a/3", "status": "discovered", "fetch_error": "blocked:403", "tier": "browser", "latency_ms": 300},
        {"provider": "greenhouse", "url": "https://boards.greenhouse.io/a/4", "status": "expired"},
        {"provider": None, "url": "https://careers.x.com/1", "status": "enriched", "has_text": 1, "inferred_from": 7},
    ]
    g = jd_report.aggregate(rows)
    gh = g[("greenhouse", "boards.greenhouse.io")]
    assert gh["rows"] == 4 and gh["pass"] == 2 and gh["closed"] == 1 and gh["renders"] == 1
    assert gh["reasons"] == {"blocked:403": 1} and sorted(gh["latency"]) == [100, 300]
    assert g[("-", "careers.x.com")]["tiers"] == {"inferred": 1}
    out = jd_report.render(g)
    assert "| greenhouse | boards.greenhouse.io | 4 |" in out and "67%" in out and "| 200 |" in out
    assert jd_report.parse_since("all") is None and jd_report.parse_since("24h") < datetime.now(timezone.utc)


def test_report_reads_a_db_without_the_new_columns():
    path, sf = _tmpdb()
    upsert_job(sf, _rec("a", raw_description=GOOD, raw={"tier": "http", "content_type": "text/html", "payload": "x"}))
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    g = jd_report.aggregate(jd_report.load_rows(con, None, judge=True), judge=True)
    assert g[("-", "acme.example")]["tiers"] == {"http": 1} and g[("-", "acme.example")]["pass"] == 1


def test_canary_offline_passes_fixtures_and_fails_on_a_broken_one():
    cfg = os.path.join(tempfile.mkdtemp(), "c.json")
    bad = os.path.join(os.path.dirname(cfg), "bad.html")
    with open(bad, "w") as f:
        f.write("<html><body>Loading...</body></html>")
    entries = [{"provider": "radancy", "fixture": "tests/fixtures/detail/radancy-job.html", "content_type": "text/html"},
               {"provider": "broken", "fixture": bad, "content_type": "text/html"},
               {"provider": "live-only", "url": "https://example.invalid/1"}]
    with open(cfg, "w") as f:
        json.dump(entries, f)
    results = jd_canary.run(entries, offline=True)
    assert [(r["provider"], r["ok"]) for r in results] == [("radancy", True), ("broken", False)]
    assert jd_canary.main(["--offline", "--config", cfg]) == 1
    assert jd_canary.main(["--offline", "--config", cfg, "--provider", "radancy"]) == 0
    assert jd_canary.main(["--offline"]) == 0      # the shipped fixtures


# --- priority -----------------------------------------------------------------

def test_priority_newest_india_tech_first_with_aging():
    now = datetime(2026, 10, 18, tzinfo=timezone.utc)
    ms = lambda days: (now - timedelta(days=days)).timestamp() * 1000
    new_in_tech = {"title": "Backend Engineer", "location": "Bengaluru, India", "postedAt": ms(1), "url": "https://a.com/1"}
    new_us_tech = {"title": "Backend Engineer", "location": "Austin, TX", "postedAt": ms(1), "url": "https://b.com/1"}
    old_us_sales = {"title": "Account Executive", "location": "Austin, TX", "postedAt": ms(60), "url": "https://c.com/1"}
    p = lambda j: runner.fetch_priority(j, now)
    assert p(new_in_tech) > p(new_us_tech) > p(old_us_sales)
    # aging: a row untouched for three weeks climbs past a fresh one of its kind (capped at +3)
    starved = {**old_us_sales, "updated_at": now - timedelta(days=21)}
    assert p(starved) > p({**old_us_sales, "postedAt": ms(1)}) and p(starved) == p(new_us_tech)
    order = runner.order_fetch_queue([old_us_sales, new_us_tech, new_in_tech], now)
    assert order == [new_in_tech, new_us_tech, old_us_sales]


def test_priority_bands_still_interleave_domains():
    now = datetime(2026, 10, 18, tzinfo=timezone.utc)
    jobs = [{"title": "Data Engineer", "location": "Pune, India", "url": f"https://{h}.com/{n}"}
            for n, h in enumerate("aaab")]
    hosts = [j["url"].split("/")[2] for j in runner.order_fetch_queue(jobs, now)]
    assert hosts[:2] == ["a.com", "b.com"]


def test_refetch_queue_is_ranked_before_the_limit():
    path, sf = _tmpdb()
    for fp, loc in (("us1", "Austin, TX"), ("us2", "Austin, TX"), ("in1", "Pune, India")):
        upsert_job(sf, {**_rec(fp, location=loc), "fetch_error": "uncertain:timeout"})
    assert [r["fingerprint"] for r in get_jobs_to_refetch(sf, None, 1)] == ["us1"]
    assert [r["fingerprint"] for r in get_jobs_to_refetch(sf, None, 1, key=runner.fetch_priority)] == ["in1"]


# --- evergreen-slot sampling --------------------------------------------------

def _worker(sf, jobs, sampler):
    calls = []

    async def fake(url, **kw):
        calls.append(url)
        return GOOD + url, "active"

    async def go():
        q = asyncio.Queue()
        for j in jobs:
            q.put_nowait(j)
        q.put_nowait(None)
        await runner.job_worker(1, q, runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0), sf,
                                None, None, [], len(jobs), {"done": 0}, asyncio.Lock(), mode="fetch_only",
                                slot_sampler=sampler)

    real = runner.fetch_jd_two_tier
    runner.fetch_jd_two_tier = fake
    try:
        asyncio.run(go())
    finally:
        runner.fetch_jd_two_tier = real
    return calls


def _slot_job(n, title="Relationship Manager - Retail (R-%d)"):
    return {"fingerprint": f"slot{n}", "company": "Bank", "title": title % n if "%d" in title else title,
            "url": f"https://bank.example/job/{n}", "location": "Mumbai, India"}


def test_slot_sampling_copies_after_k_identical_jds():
    path, sf = _tmpdb()
    for n in (1, 2, 3):
        upsert_job(sf, {**_slot_job(n), "raw_description": GOOD, "status": "fetched"})
    os.environ.pop("SEEDER_SLOT_SAMPLE", None)
    assert runner.make_slot_sampler(sf) is None                      # default: off
    os.environ["SEEDER_SLOT_SAMPLE"] = "1"
    try:
        sampler = runner.make_slot_sampler(sf)
    finally:
        os.environ.pop("SEEDER_SLOT_SAMPLE")
    calls = _worker(sf, [_slot_job(4), _slot_job(5, "Branch Manager")], sampler)
    assert calls == ["https://bank.example/job/5"]
    with sf() as s:
        rows = {r.fingerprint: r for r in s.query(SeededJob).all()}
        src_id = rows["slot1"].id
        assert rows["slot4"].inferred_from == src_id and rows["slot4"].raw_description == GOOD
        assert rows["slot4"].status == "fetched" and rows["slot5"].inferred_from is None
        assert s.query(JobRaw).filter(JobRaw.job_id == rows["slot4"].id).count() == 0


def test_slot_sampling_off_or_differing_samples_fetch_normally():
    path, sf = _tmpdb()
    for n in (1, 2, 3):
        upsert_job(sf, {**_slot_job(n), "raw_description": GOOD + str(n), "status": "fetched"})
    assert _worker(sf, [_slot_job(4)], runner.SlotSampler(sf)) == ["https://bank.example/job/4"]
    path, sf = _tmpdb()
    for n in (1, 2, 3):
        upsert_job(sf, {**_slot_job(n), "raw_description": GOOD, "status": "fetched"})
    assert _worker(sf, [_slot_job(4)], None) == ["https://bank.example/job/4"]  # flag off: no sampler
    # fetched rows this run count as samples too: 3 identical fetches, then the 4th is copied
    path, sf = _tmpdb()
    sampler = runner.SlotSampler(sf)
    calls = []

    async def fake(url, **kw):
        calls.append(url)
        return GOOD, "active"

    async def go():
        q = asyncio.Queue()
        for n in range(1, 6):
            q.put_nowait(_slot_job(n))
        q.put_nowait(None)
        await runner.job_worker(1, q, runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0), sf,
                                None, None, [], 5, {"done": 0}, asyncio.Lock(), mode="fetch_only", slot_sampler=sampler)
    real = runner.fetch_jd_two_tier
    runner.fetch_jd_two_tier = fake
    try:
        asyncio.run(go())
    finally:
        runner.fetch_jd_two_tier = real
    assert len(calls) == 3
