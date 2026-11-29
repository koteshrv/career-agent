"""
Enricher / row-lifecycle checks. No network, no real API keys:
    python tests/test_enricher.py        (also collected by pytest)
"""
import asyncio
import os
import sys
import tempfile
import time
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from extractor import ai_extractor as ax
from database import pg
from database.db import (
    MAX_ENRICH_ATTEMPTS, MAX_FETCH_ATTEMPTS, SeededJob, count_jobs_for_enrichment, get_existing_fingerprints,
    get_jobs_for_enrichment, get_jobs_to_refetch, init_db, mark_pushed, normalize_workplace,
    upsert_job,
)

GOOD = "Responsibilities: build services. Requirements: 3+ years Python. " * 10
KEY_ENV = ("GEMINI_API_KEYS", "GOOGLE_API_KEYS", "AI_API_KEYS", "GEMMA_API_KEYS",
           "GEMINI_API_KEY", "GOOGLE_API_KEY", "AI_API_KEY", "GEMMA_API_KEY")


def _db():
    return init_db(os.path.join(tempfile.mkdtemp(), "t.db"))


def _row(sf, fp):
    with sf() as s:
        r = s.query(SeededJob).filter(SeededJob.fingerprint == fp).one()
        s.expunge(r)
        return r


def _add(sf, fp, status="fetched", company="Acme", raw=GOOD, closed=False):
    upsert_job(sf, {"fingerprint": fp, "company": company, "title": f"Engineer {fp}", "url": f"https://acme.example/{fp}",
                    "location": "Pune, India", "raw_description": raw, "status": status})
    if closed:
        with sf() as s:
            s.query(SeededJob).filter(SeededJob.fingerprint == fp).update({SeededJob.closed_at: datetime.now(timezone.utc)})
            s.commit()


class _patch:
    """Temporarily replace module attributes / env vars."""
    def __init__(self, attrs=(), env=None):
        self.attrs, self.env, self.saved = list(attrs), env or {}, []

    def __enter__(self):
        for mod, name, val in self.attrs:
            self.saved.append((mod, name, getattr(mod, name)))
            setattr(mod, name, val)
        self.saved_env = {k: os.environ.get(k) for k in list(self.env) + list(KEY_ENV)}
        for k in KEY_ENV:
            os.environ.pop(k, None)
        for k, v in self.env.items():
            os.environ[k] = v

    def __exit__(self, *exc):
        for mod, name, val in self.saved:
            setattr(mod, name, val)
        for k, v in self.saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


# ---------------------------------------------------------------- SlotPool

def test_slot_pool_is_built_the_way_runner_builds_it():
    with _patch(env={"GEMINI_MODELS": "model-a, model-b"}):
        pool = runner.build_slot_pool(["key-one-123456", "key-two-123456"])
        assert pool.total_slots == 4 and pool.num_keys == 2
        assert [s.model for s in pool.slots[:2]] == ["model-a", "model-b"]
    with _patch():
        pool = runner.build_slot_pool(["key-one-123456"])
        assert [s.model for s in pool.slots] == [m for m, _ in ax.DEFAULT_MODELS]
        assert runner.build_slot_pool(None).total_slots == 0  # no keys anywhere: empty pool, no crash


def test_acquire_slot_returns_none_instead_of_hanging():
    pool = ax.SlotPool(api_keys=["key-one-123456"], models_config=[("m1", 20), ("m2", 20)])
    for s in pool.slots:
        s.is_exhausted = True
    t0 = time.monotonic()
    assert asyncio.run(pool.acquire_slot(max_wait=60)) is None
    for s in pool.slots:  # alive but cooling down past the wait budget: give up at once
        s.is_exhausted = False
        s.cooldown_until = time.monotonic() + 1000
    assert asyncio.run(pool.acquire_slot(max_wait=60)) is None
    assert time.monotonic() - t0 < 1.0


def _fake_api(behaviour):
    async def call(prompt, slot, client, timeout=120.0, max_output_tokens=0):
        kind = behaviour[slot.model]
        if kind == "404":
            raise ax.ModelNotFound("HTTP 404")
        if kind == "daily":
            raise ax.RateLimitException(retry_after=30, status_code=429, daily=True)
        if kind == "badkey":
            raise ax.KeyRejected("HTTP 400 API_KEY_INVALID")
        if kind == "minute":
            raise ax.RateLimitException(retry_after=30, status_code=429)
        return '[{"batch_id": 0, "seniority": "mid", "cleaned_description": "# Eng"}]', {"in": 1, "out": 1, "total": 2}, 0.01
    return call


def test_429_and_404_handling():
    job = {"company": "Acme", "title": "Eng", "raw_description": GOOD}
    models = [("gone", 20), ("daily", 20), ("ok", 20)]
    behaviour = {"gone": "404", "daily": "daily", "ok": "ok"}
    pool = ax.SlotPool(api_keys=["key-one-123456", "key-two-123456"], models_config=models)
    with _patch([(ax, "call_gemma_api", _fake_api(behaviour))]):
        out = asyncio.run(ax.extract_batch_metadata_async([job], pool))
    assert runner.has_metadata(out[0]) and out[0]["seniority"] == "mid"
    state = {(s.name.split("[")[0], s.model): s.is_exhausted for s in pool.slots}
    assert state[("Key1", "gone")] and state[("Key2", "gone")]  # 404 retires the model on every key
    assert state[("Key1", "daily")] and not state[("Key1", "ok")]

    # A rejected key retires every slot on that key; with nothing left the call raises, not hangs.
    pool = ax.SlotPool(api_keys=["key-one-123456"], models_config=[("badkey", 20), ("ok", 20)])
    with _patch([(ax, "call_gemma_api", _fake_api({"badkey": "badkey", "ok": "ok"}))]):
        try:
            asyncio.run(ax.extract_batch_metadata_async([job], pool))
            assert False, "expected QuotaExhausted"
        except ax.QuotaExhausted:
            pass
    assert all(s.is_exhausted for s in pool.slots)

    # Per-minute 429 on the only slot: cooled down (not retired), and the call
    # gives up within the wait budget instead of hanging.
    pool = ax.SlotPool(api_keys=["key-one-123456"], models_config=[("minute", 20)])
    with _patch([(ax, "call_gemma_api", _fake_api({"minute": "minute"}))], env={"AI_MAX_SLOT_WAIT": "5"}):
        try:
            asyncio.run(ax.extract_batch_metadata_async([job], pool))
            assert False, "expected QuotaExhausted"
        except ax.QuotaExhausted:
            pass
    assert not pool.slots[0].is_exhausted and pool.slots[0].remaining_cooldown > 20


# ---------------------------------------------------------------- prompts

def test_batch_prompt_asks_for_metadata_only():
    """15 Markdown JDs in one answer made the model compress them to ~20% of the
    raw text, and that summary then became the stored description."""
    prompt = ax.build_batch_extraction_prompt([{"company": "Acme", "title": "Eng", "raw_description": GOOD}] * 3)
    assert '"cleaned_description": "#' not in prompt and "## Responsibilities" not in prompt
    assert "cleaned_description" not in prompt and "Never rewrite" in prompt
    for rule in ("yoe_min, yoe_max: int|null", "currency: ISO-4217", "onsite|hybrid|remote", "intern|entry|junior|mid"):
        assert rule in prompt, rule
    # the single-job prompt has the same rules and no description either
    single = ax.build_extraction_prompt("Acme", "Eng", GOOD)
    assert "cleaned_description" not in single and "Never guess a currency" in single


# ---------------------------------------------------------------- batch worker

def _run_batch_worker(sf, batch, fake_extract):
    async def go():
        q = asyncio.Queue()
        q.put_nowait(batch)
        q.put_nowait(None)
        stop = {"quota": False}
        sink = []
        await runner.batch_enrich_worker(1, q, sf, None, None, sink, len(batch), {"done": 0}, asyncio.Lock(), stop=stop)
        return stop, sink
    with _patch([(runner, "extract_batch_metadata_async", fake_extract)]):
        return asyncio.run(go())


def test_failed_batch_stays_fetched():
    sf = _db()
    for fp in ("a", "b"):
        _add(sf, fp)
    batch = get_jobs_for_enrichment(sf)

    async def half_fails(batch, **kw):
        return [{"_slot_used": "x", "_tokens": {}}, {"batch_id": 1, "seniority": "mid", "cleaned_description": "# B"}]
    stop, sink = _run_batch_worker(sf, batch, half_fails)
    assert _row(sf, "a").status == "fetched" and _row(sf, "a").structured_metadata is None
    assert _row(sf, "b").status == "enriched" and '"seniority": "mid"' in _row(sf, "b").structured_metadata
    assert sink == ["b"] and not stop["quota"]

    async def no_quota(batch, **kw):
        raise ax.QuotaExhausted("none left")
    stop, _ = _run_batch_worker(sf, get_jobs_for_enrichment(sf), no_quota)
    assert stop["quota"] and _row(sf, "a").status == "fetched"


# ---------------------------------------------------------------- upsert / lifecycle

def test_upsert_does_not_clobber_description():
    sf = _db()
    _add(sf, "a")
    upsert_job(sf, {"fingerprint": "a", "raw_description": None, "status": "discovered", "fetch_error": "blocked"})
    r = _row(sf, "a")
    assert r.raw_description == GOOD and r.status == "discovered" and r.fetch_error == "blocked" and r.fetch_attempts == 1
    upsert_job(sf, {"fingerprint": "a", "raw_description": "", "status": "expired"})
    assert _row(sf, "a").raw_description == GOOD
    upsert_job(sf, {"fingerprint": "a", "raw_description": GOOD + " v2", "status": "fetched"})  # a good fetch resets the counter
    r = _row(sf, "a")
    assert r.raw_description == GOOD + " v2" and r.fetch_error is None and r.fetch_attempts == 0 and r.status == "fetched"


def test_changed_description_clears_push_and_enrichment():
    sf = _db()
    upsert_job(sf, {"fingerprint": "a", "company": "Acme", "title": "T", "url": "u", "raw_description": GOOD,
                    "cleaned_description": "# T", "structured_metadata": {"seniority": "mid"}, "status": "enriched"})
    mark_pushed(sf, ["a"])
    upsert_job(sf, {"fingerprint": "a", "raw_description": GOOD, "status": "enriched"})  # same text: untouched
    assert _row(sf, "a").pushed_at is not None
    upsert_job(sf, {"fingerprint": "a", "raw_description": GOOD + " new", "status": "fetched"})
    r = _row(sf, "a")
    assert r.pushed_at is None and r.structured_metadata is None and r.cleaned_description is None and r.status == "fetched"


def test_enrichment_attempts_are_capped():
    """Nothing counted AI failures, so an unparseable row sat at the head of the
    id-ordered queue and burned quota on every run, forever."""
    sf = _db()
    for fp in ("poison", "good"):
        _add(sf, fp)

    async def nothing(batch, **kw):
        return [{"_slot_used": "K1"} for _ in batch]
    for attempt in range(1, MAX_ENRICH_ATTEMPTS + 1):
        rows = get_jobs_for_enrichment(sf)
        assert [r["fingerprint"] for r in rows] == ["poison", "good"]
        _run_batch_worker(sf, rows, nothing)
        r = _row(sf, "poison")
        assert r.enrich_attempts == attempt
        assert r.status == ("failed" if attempt == MAX_ENRICH_ATTEMPTS else "fetched")
    # capped rows leave the queue (and show up in scripts/export_bad_jds.py as 'failed')
    assert get_jobs_for_enrichment(sf) == [] and count_jobs_for_enrichment(sf) == 0
    assert _row(sf, "poison").raw_description == GOOD  # the text is kept for the audit

    # a fresh fetch with new text gives the AI a new budget
    runner.save_fetch_result(sf, {"fingerprint": "poison", "company": "Acme", "title": "T", "url": "u"}, GOOD + " v2", "active")
    r = _row(sf, "poison")
    assert r.enrich_attempts == 0 and r.status == "fetched"
    assert [x["fingerprint"] for x in get_jobs_for_enrichment(sf)] == ["poison"]


def test_has_metadata_rejects_a_partial_object():
    """A truncated batch item ({cleaned_description, _slot_used, batch_id}) used to
    count as enriched and was stored with structured_metadata = {}."""
    assert not runner.has_metadata({"cleaned_description": "# Eng", "_slot_used": "K1", "batch_id": 0})
    assert not runner.has_metadata({}) and not runner.has_metadata(None)
    assert not runner.has_metadata({"batch_id": 0, "is_expired": False, "benefits": []})
    assert not runner.has_metadata({"seniority": None, "tech_stack": [], "yoe_min": None})
    assert runner.has_metadata({"batch_id": 0, "seniority": "mid"})
    assert runner.has_metadata({"yoe_min": 0})  # 0 years is a real answer
    assert runner.has_metadata({"structured_metadata": {"tech_stack": ["Python"]}})

    sf = _db()
    _add(sf, "a")
    batch = get_jobs_for_enrichment(sf)

    async def truncated(batch, **kw):
        return [{"cleaned_description": "# Eng", "_slot_used": "K1", "batch_id": 0}]
    _run_batch_worker(sf, batch, truncated)
    assert _row(sf, "a").status == "fetched" and _row(sf, "a").structured_metadata is None


def test_unchanged_refetch_does_not_demote_an_enriched_row():
    """save_fetch_result always passes status='fetched' on a good fetch, so a
    re-fetch of unchanged text used to flip enriched -> fetched and re-spend AI
    quota on a row that was already enriched and pushed."""
    sf = _db()
    upsert_job(sf, {"fingerprint": "a", "company": "Acme", "title": "T", "url": "https://acme.example/a",
                    "raw_description": GOOD, "cleaned_description": "# T",
                    "structured_metadata": {"seniority": "mid"}, "status": "enriched"})
    mark_pushed(sf, ["a"])
    runner.save_fetch_result(sf, {"fingerprint": "a", "company": "Acme", "title": "T", "url": "u"}, GOOD, "active")
    r = _row(sf, "a")
    assert r.status == "enriched" and r.pushed_at is not None
    assert '"seniority": "mid"' in r.structured_metadata and r.cleaned_description == "# T"
    assert count_jobs_for_enrichment(sf) == 0
    # changed text still re-queues the row for the AI
    runner.save_fetch_result(sf, {"fingerprint": "a", "company": "Acme", "title": "T", "url": "u"}, GOOD + " v2", "active")
    r = _row(sf, "a")
    assert r.status == "fetched" and r.structured_metadata is None and r.pushed_at is None
    assert count_jobs_for_enrichment(sf) == 1


def test_workplace_is_normalised_once_for_both_write_paths():
    """The AI returned 14 different words for remote_policy (~16% outside
    {remote, hybrid, onsite}) and the push path turned every one into 'onsite'."""
    assert normalize_workplace("On-Site") == normalize_workplace("in office") == "onsite"
    assert normalize_workplace("Work From Home") == "remote" and normalize_workplace("hybrid") == "hybrid"
    assert normalize_workplace("unknown") is None and normalize_workplace("flexible") is None
    assert normalize_workplace("not specified") is None and normalize_workplace(None) is None

    sf = _db()
    _add(sf, "a")
    upsert_job(sf, {"fingerprint": "a", "workplace": "Remote"})
    assert _row(sf, "a").workplace == "remote"
    upsert_job(sf, {"fingerprint": "a", "workplace": "unknown"})  # junk never overwrites
    assert _row(sf, "a").workplace == "remote"
    upsert_job(sf, {"fingerprint": "a", "workplace": "on-site"})
    assert _row(sf, "a").workplace == "onsite"
    # both write paths take the vetted column, not the AI's free text
    row = {"fingerprint": "a", "company": "Acme", "title": "T", "url": "https://acme.example/a",
           "workplace": "hybrid", "structured_metadata": {"remote_policy": "field"}, "raw_description": GOOD}
    assert pg.to_params(row)["workplace_type"] == "hybrid"


def test_row_fails_after_max_attempts():
    sf = _db()
    for i in range(1, MAX_FETCH_ATTEMPTS + 1):
        runner.save_fetch_result(sf, {"fingerprint": "a", "company": "Acme", "title": "T", "url": "u"}, None, "bad:nav_only")
        r = _row(sf, "a")
        assert r.fetch_attempts == i and r.fetch_error == "bad:nav_only"
        assert r.status == ("failed" if i == MAX_FETCH_ATTEMPTS else "discovered")
        assert (get_existing_fingerprints(sf, ["a"]) == {"a"}) == (i == MAX_FETCH_ATTEMPTS)  # 'failed' counts as stored


def test_enrichment_query_is_chunked_and_skips_closed_and_expired():
    sf = _db()
    for fp in ("f1", "f2", "f3"):
        _add(sf, fp)
    _add(sf, "closed", closed=True)
    _add(sf, "exp", status="expired")
    _add(sf, "disc", status="discovered")  # a requeued row keeps its old text: not for the AI
    upsert_job(sf, {"fingerprint": "enr", "company": "Acme", "title": "T", "url": "u", "raw_description": GOOD,
                    "structured_metadata": {"a": 1}, "status": "enriched"})
    assert count_jobs_for_enrichment(sf) == 3
    first = get_jobs_for_enrichment(sf, limit=2)
    rest = get_jobs_for_enrichment(sf, limit=2, after_id=first[-1]["id"])
    assert [r["fingerprint"] for r in first + rest] == ["f1", "f2", "f3"]
    assert get_jobs_for_enrichment(sf, limit=2, after_id=rest[-1]["id"]) == []


def _cli_db():
    path = os.path.join(tempfile.mkdtemp(), "t.db")
    return path, init_db(path)


def _cli(path, **kw):
    args = dict(limit_companies=None, max_jobs=None, company_filter=None, concurrency=2, min_domain_delay=0.0,
                no_push=True, api_url="https://api.example", db_path=path)
    args.update(kw)
    asyncio.run(runner.run_seeder_async(**args))


def test_enrich_only_quality_gate_and_quota_stop():
    path, sf = _cli_db()
    for fp in ("a", "junk", "b", "c"):
        _add(sf, fp)

    def fake_assess(text, title="", company=""):
        ok = "junk" not in title
        return {"ok": ok, "reason": None if ok else "nav_only", "closed": False, "chars": len(text)}

    async def enrich(batch, **kw):
        return [{"batch_id": i, "seniority": "mid"} for i in range(len(batch))]
    with _patch([(runner, "assess", fake_assess), (runner, "extract_batch_metadata_async", enrich)], env={"GEMINI_MODELS": "m1"}):
        _cli(path, enrich_only=True, api_keys=["fake-key-123456"], max_jobs=2)
    # Newest first (iter_jobs_for_enrichment): c and b fill max_jobs=2, the oldest row waits.
    assert [_row(sf, fp).status for fp in ("a", "junk", "b", "c")] == ["fetched", "discovered", "enriched", "enriched"]
    assert _row(sf, "junk").fetch_error == "bad:nav_only" and _row(sf, "junk").raw_description == GOOD

    async def quota(batch, **kw):
        raise ax.QuotaExhausted("none left")
    with _patch([(runner, "extract_batch_metadata_async", quota)], env={"GEMINI_MODELS": "m1"}):
        _cli(path, enrich_only=True, api_keys=["fake-key-123456"])  # returns, does not hang
    assert _row(sf, "a").status == "fetched"

    with _patch():  # no keys at all: exits cleanly
        _cli(path, enrich_only=True)


def test_refetch_selects_discovered_rows_and_applies_contract():
    path, sf = _cli_db()
    _add(sf, "ok", status="discovered", raw="old nav menu junk")
    _add(sf, "blk", status="discovered", raw=None)
    _add(sf, "gone", status="discovered", raw=None)
    _add(sf, "other", status="discovered", company="Beta", raw=None)
    _add(sf, "shut", status="discovered", raw=None, closed=True)
    _add(sf, "done", status="fetched")
    assert [r["fingerprint"] for r in get_jobs_to_refetch(sf, ["ACME"])] == ["ok", "blk", "gone"]
    assert len(get_jobs_to_refetch(sf, None, 2)) == 2

    seen = []

    async def fake_fetch(url, allow_playwright=True, force_playwright=False, company=None, title="", ats_provider=None, **kw):
        seen.append(url)
        if url.endswith("/ok"):
            return GOOD, "active"
        return (None, "expired") if url.endswith("/gone") else (None, "blocked")
    with _patch([(runner, "fetch_jd_two_tier", fake_fetch)]):
        _cli(path, refetch=True, company_filter="acme")
    assert sorted(u.rsplit("/", 1)[1] for u in seen) == ["blk", "gone", "ok"]
    assert _row(sf, "ok").status == "fetched" and _row(sf, "ok").raw_description == GOOD
    assert _row(sf, "blk").status == "discovered" and _row(sf, "blk").fetch_error == "blocked"
    assert _row(sf, "gone").status == "expired"
    assert _row(sf, "other").status == "discovered" and _row(sf, "other").fetch_attempts in (0, None)



def test_permanent_failures_fail_after_one_confirming_retry():
    sf = _db()
    job = {"company": "Acme", "title": "T", "url": "u"}
    for fp, err, failed_at in (("b", "blocked:403", 2), ("w", "blocked:waf", 2), ("p", "bad:placeholder", 2),
                               ("t", "uncertain:timeout", MAX_FETCH_ATTEMPTS), ("n", "bad:nav_only", MAX_FETCH_ATTEMPTS)):
        for i in range(1, failed_at + 1):
            runner.save_fetch_result(sf, {**job, "fingerprint": fp}, None, err)
            assert _row(sf, fp).status == ("failed" if i == failed_at else "discovered"), (fp, i)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
