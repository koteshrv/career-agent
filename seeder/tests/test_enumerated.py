"""
Checks for the enumerated-tier logic (loading, hash-bucket scheduling, the
memory-bounded batch pipeline, inline-description fetch skip). No network:
    python tests/test_enumerated.py        (also collected by pytest)
"""
import asyncio
import json
import os
import sys
import tempfile
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database.db import SeededJob, get_db_stats, init_db

# Passes fetcher.jd_quality.assess (>= 3 signal patterns, long enough, no junk markers).
GOOD_JD = (
    "About the role: we are looking for an engineer. Responsibilities: you will design, "
    "build and maintain distributed systems for our customers and work closely with the team. "
    "Requirements: 3+ years of experience with Python, knowledge of SQL and ability to lead projects. "
    "Bachelor degree preferred. "
) * 2


def _write_providers(curated, enumerated=None):
    d = tempfile.mkdtemp()
    path = os.path.join(d, "providers.json")
    with open(path, "w") as f:
        json.dump(curated, f)
    if enumerated is not None:
        with open(os.path.join(d, "providers-enumerated.json"), "w") as f:
            json.dump(enumerated, f)
    return path


class _patch:
    def __init__(self, patches):
        self.patches = patches

    def __enter__(self):
        self.saved = [(obj, name, getattr(obj, name)) for obj, name, _ in self.patches]
        for obj, name, val in self.patches:
            setattr(obj, name, val)

    def __exit__(self, *a):
        for obj, name, val in self.saved:
            setattr(obj, name, val)


def test_enumerated_loading_collision_and_tier_filter():
    curated = [{"company": "Stripe", "provider": "greenhouse",
                "api": "https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=true"}]
    enumerated = [
        # collides with curated Stripe (case-insensitive): curated wins
        {"name": "stripe", "provider": "greenhouse", "careers_url": "https://job-boards.greenhouse.io/stripe",
         "tier": "enumerated", "jobs_found": 5},
        {"name": "NewCo", "provider": "lever", "api": "https://api.lever.co/v0/postings/newco",
         "tier": "enumerated", "jobs_found": 3},
    ]
    path = _write_providers(curated, enumerated)
    allp = runner.load_all_providers(path)
    assert [t["company"] for t in allp] == ["Stripe", "NewCo"]
    assert "tier" not in allp[0]
    newco = allp[1]
    assert newco["tier"] == "enumerated" and newco["jobs_found"] == 3
    assert newco["skip_jd_fetch"] is True  # inline descriptions: no blind JD fetch
    assert [t["company"] for t in runner.load_all_providers(path, tier="curated")] == ["Stripe"]
    assert [t["company"] for t in runner.load_all_providers(path, tier="enumerated")] == ["NewCo"]

    # No enumerated file: curated only, enumerated tier empty.
    path2 = _write_providers(curated)
    assert [t["company"] for t in runner.load_all_providers(path2)] == ["Stripe"]
    assert runner.load_all_providers(path2, tier="enumerated") == []


def test_seeded_tier_is_opt_in_and_skips_taken_names():
    curated = [{"company": "Stripe", "provider": "greenhouse", "api": "x"}]
    enumerated = [{"company": "EnumCo", "provider": "lever", "api": "y", "tier": "enumerated", "jobs_found": 1}]
    path = _write_providers(curated, enumerated)
    seeded = [{"company": "SeedCo", "provider": "ashby", "url": "u", "tier": "seeded", "jobs_found": 9},
              {"company": "enumco", "provider": "ashby", "url": "u2", "tier": "seeded"}]  # name taken: skipped
    with open(os.path.join(os.path.dirname(path), "providers-seeded.json"), "w") as f:
        json.dump(seeded, f)
    got = runner.load_all_providers(path, tier="seeded")
    assert [t["company"] for t in got] == ["SeedCo"]
    assert got[0]["tier"] == "enumerated" and got[0]["skip_jd_fetch"] is True  # runs the enumerated batch pipeline
    assert "SeedCo" not in [t["company"] for t in runner.load_all_providers(path)]  # never part of "all"
    assert "SeedCo" not in [t["company"] for t in runner.load_all_providers(path, tier="enumerated")]


def test_hash_bucket_scheduling_is_a_deterministic_daily_slice():
    targets = [{"company": f"enumco-{i}", "tier": "enumerated"} for i in range(2400)]
    targets.append({"company": "Curated"})
    pick = lambda h, runs={}: runner.select_scheduled_targets(targets, runs, datetime(2026, 1, 1, h))

    names = [t["company"] for t in pick(5)]
    assert "Curated" in names                         # curated boards run every hour
    n_enum = len(names) - 1
    assert 60 <= n_enum <= 140                        # ~1/24th of 2400
    assert [t["company"] for t in pick(5)] == names   # deterministic

    seen = set()
    total = 0
    for h in range(24):
        bucket = [t["company"] for t in pick(h) if t.get("tier") == "enumerated"]
        total += len(bucket)
        seen.update(bucket)
    assert total == 2400 and len(seen) == 2400        # buckets partition the set: each board exactly once a day

    # A heavy enumerated board still runs once a day, but only on a heavy-slot hour.
    runs = {"enumco-7": {"jobs_found": 99999, "seconds": 5, "ok": True, "last_run_at": None}}
    hours = [h for h in range(24) if "enumco-7" in {t["company"] for t in pick(h, runs)}]
    assert len(hours) == 1 and hours[0] % 4 == 0


def test_batch_pipeline_bounded_upserts_and_inline_skip():
    os.environ["SEEDER_ENUM_BATCH"] = "100"
    try:
        db_dir = tempfile.mkdtemp()
        db_path = os.path.join(db_dir, "t.db")
        sf = init_db(db_path)
        enum_targets = [{"company": f"Co{i}", "provider": "fake", "tier": "enumerated", "skip_jd_fetch": True}
                        for i in range(500)]

        def fake_scrape(target):
            c = target["company"]
            jobs = [{"url": f"https://jobs.example/{c}/{n}", "title": f"Role {n}",
                     "location": "Pune, India", "description": GOOD_JD} for n in range(10)]
            jobs[0]["description"] = "apply now"  # fails the quality gate -> falls back to a real fetch
            return jobs

        peak = {"n": 0}
        real_gef = runner.get_existing_fingerprints

        def spy_gef(sf_, fps):
            peak["n"] = max(peak["n"], len(fps))
            return real_gef(sf_, fps)

        fetch_calls = {"n": 0}

        async def fake_fetch(*a, **kw):
            fetch_calls["n"] += 1  # only bad-card jobs reach here; inline JDs never do
            return None, "bad:empty"

        def run():
            m = runner.MetricsCollector()
            return asyncio.run(runner.run_enumerated_batches(
                enum_targets, sf, m, concurrency=2, min_domain_delay=0.0, fetch_only=True))

        with _patch([(runner, "scrape_provider_unfiltered", fake_scrape),
                     (runner, "get_existing_fingerprints", spy_gef),
                     (runner, "fetch_jd_two_tier", fake_fetch)]):
            totals = run()
            assert totals["companies"] == 500 and totals["new"] == 5000
            assert peak["n"] <= 1000  # 100 companies x 10 jobs per batch, never the full 5000
            stats = get_db_stats(sf)
            assert stats["total"] == 5000 and stats["fetched"] == 4500

            with sf() as s:
                good = s.query(SeededJob).filter(SeededJob.status == "fetched").first()
                assert good.raw_description == GOOD_JD.strip()  # inline description, whitespace-normalized
                bad = s.query(SeededJob).filter(SeededJob.status == "discovered").first()
                assert bad is not None and bad.fetch_error.startswith("bad:")
                assert s.query(SeededJob).filter(SeededJob.status == "discovered").count() == 500
            assert fetch_calls["n"] == 500  # one fallback fetch per bad card, none for inline JDs

            # No discovery cache file for enumerated runs.
            assert not os.path.exists(os.path.join(db_dir, "discovered_jobs.json"))

            # Second sweep: the 4500 stored rows dedupe away; only the 500
            # quality-gate failures ('discovered') are retried.
            totals2 = run()
            assert totals2["new"] == 500 and totals2["seen"] == 4500
            with sf() as s:
                assert s.query(SeededJob).count() == 5000
    finally:
        os.environ.pop("SEEDER_ENUM_BATCH", None)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)


def test_duplicate_company_in_providers_is_flagged(capsys=None):
    """Two boards for one company silently close each other's jobs — warn about it."""
    import logging, tempfile, json as _json, os as _os
    d = tempfile.mkdtemp()
    p = _os.path.join(d, "providers.json")
    _json.dump([{"company": "Acme", "provider": "lever", "careers_url": "https://a"},
                {"company": "acme", "provider": "greenhouse", "careers_url": "https://b"},
                {"company": "Other", "provider": "lever", "careers_url": "https://c"}], open(p, "w"))
    records = []
    handler = logging.Handler()
    handler.emit = lambda r: records.append(r.getMessage())
    runner.logger.addHandler(handler)
    try:
        targets = runner.load_all_providers(p)
    finally:
        runner.logger.removeHandler(handler)
    assert len(targets) == 3  # nothing dropped; the operator decides
    warned = [m for m in records if "twice" in m]
    assert warned and "acme" in warned[0].lower() and "greenhouse" in warned[0]
