import asyncio, json, os, sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from database import pg
from extractor import ai_extractor as ax


def test_normalize_coerces_and_drops():
    m = ax.normalize_metadata({
        "batch_id": 3, "cleaned_description": "model text", "junk": 1,
        "seniority": "Senior", "job_category": "wizard", "yoe_min": "3", "yoe_max": -1,
        "remote_policy": "On-site", "tech_stack": ["Python", "python", " Go ", "", 5, None] + [f"t{i}" for i in range(30)],
        "salary_min": "120000", "currency": "usd", "location_country": "India", "is_expired": "false",
        "requirements_summary": "a" * 500, "key_points": ["x"],
    }, model="gemma-x", key_points=False, now=datetime(2026, 1, 1, tzinfo=timezone.utc))
    assert m["seniority"] == "senior" and m["job_category"] is None
    assert (m["yoe_min"], m["yoe_max"]) == (3, None) and m["remote_policy"] == "onsite"
    assert m["tech_stack"][:3] == ["Python", "Go", "5"] and len(m["tech_stack"]) == 20
    assert m["salary_min"] == 120000 and m["currency"] == "USD" and m["location_country"] is None
    assert m["is_expired"] is False and len(m["requirements_summary"]) == 300
    assert "cleaned_description" not in m and "junk" not in m and "key_points" not in m and "batch_id" not in m
    assert m["schema_version"] == 2 and m["enrich_model"] == "gemma-x" and m["enriched_at"].startswith("2026-01-01")


def test_normalize_failed_answers_and_key_points():
    assert ax.normalize_metadata({"batch_id": 0}) == {} and ax.normalize_metadata("x") == {}
    m = ax.normalize_metadata({"seniority": "mid", "key_points": ["a", "b", "c", "d", "e", "f"]}, key_points=True)
    assert m["key_points"] == list("abcde")


def test_prompts_have_no_cleaned_description_and_key_points_gated(monkeypatch):
    job = [{"company": "A", "title": "T", "raw_description": "d" * 60}]
    monkeypatch.delenv("ENRICH_KEY_POINTS", raising=False)
    for p in (ax.build_batch_extraction_prompt(job), ax.build_extraction_prompt("A", "T", "d")):
        assert "cleaned_description" not in p and "key_points" not in p and "core_title" in p
    monkeypatch.setenv("ENRICH_KEY_POINTS", "1")
    assert "key_points" in ax.build_batch_extraction_prompt(job)


def test_parser_shapes_and_partial_batch():
    items = ax._json_items('```json\n{"results": [{"batch_id": 1, "seniority": "mid"}, "bad", {"batch_id": 0}]}\n```'.strip("`json\n"))
    out = ax.map_batch_results(items, 3)
    assert out[1]["seniority"] == "mid" and out[0] == {"batch_id": 0} and out[2] == {}
    assert ax.map_batch_results(ax._json_items('[{"seniority":"a"},{"seniority":"b"}]'), 2)[1]["seniority"] == "b"
    assert ax.map_batch_results([{"batch_id": "1", "x": 1}], 2) == [{}, {"batch_id": "1", "x": 1}]
    try:
        ax._json_items("nope")
        assert False
    except ValueError:
        pass


def test_batch_end_to_end_with_fake_call(monkeypatch):
    async def fake(prompt, slot, client, timeout, max_output_tokens):
        return json.dumps([{"batch_id": 1, "seniority": "lead", "cleaned_description": "x"}, {"oops": 1}]), {"in": 10, "out": 5}, 0.1
    monkeypatch.setattr(ax, "call_gemma_api", fake)
    pool = ax.SlotPool(api_keys=["k" * 20], models_config=[("m", 5)])
    jobs = [{"company": "A", "title": str(i), "raw_description": "d"} for i in range(2)]
    res = asyncio.run(ax.extract_batch_metadata_async(jobs, pool, http_client=object()))
    assert not ax.has_metadata_keys(res[0]) if hasattr(ax, "has_metadata_keys") else "seniority" not in res[0]
    assert res[1]["seniority"] == "lead" and res[1]["schema_version"] == 2 and "cleaned_description" not in res[1]
    assert res[1]["_tokens"]["in"] == 10


def test_env_defaults(monkeypatch):
    monkeypatch.delenv("AI_BATCH_SIZE", raising=False)
    monkeypatch.delenv("AI_REQUEST_TIMEOUT", raising=False)
    assert ax.default_batch_size() == 8 and ax.request_timeout() == 180


def test_pg_cleaned_is_rendered_markdown_and_meta_sql():
    row = {"fingerprint": "f", "company": "A", "title": "T", "url": "https://a.example/1",
           "raw_description": "Role\n\n" + "line of text " * 30, "cleaned_description": "OLD MODEL TEXT",
           "structured_metadata": {}}
    p = pg.to_params(row)
    assert "OLD MODEL TEXT" not in p["cleaned_description"]
    sql = pg._UPSERT
    assert "{META}" not in sql and "schema_version" in sql and "= '{}'::jsonb THEN jobs.structured_metadata" in sql
    assert "cleaned_description = COALESCE(EXCLUDED.cleaned_description" in sql
    import hashlib
    from datetime import timedelta
    base = dict(row, structured_metadata={"schema_version": 2, "seniority": "mid"}, location="Pune",
                date_posted=datetime.now(timezone.utc).isoformat())
    p = pg.to_params(base)
    md5 = hashlib.md5(p["cleaned_description"].encode()).hexdigest()
    def noop(existing_meta, new_meta):
        q = dict(p, structured_metadata=json.dumps(new_meta))
        ex = ("active", q["company"], q["title"], q["location"], q["url"], q["ats_provider"], q["workplace_type"],
              q["country_code"], md5, q["content_hash"], existing_meta, datetime.now(timezone.utc) - timedelta(days=1),
              None)
        return pg._is_noop(q, ex)
    assert not noop({"seniority": "mid"}, {"schema_version": 2, "seniority": "mid"})  # v1 -> v2 rewrites
    assert noop({"schema_version": 2, "seniority": "mid"}, {})                       # empty never wipes
    assert noop({"schema_version": 2, "x": 1}, {"schema_version": 1, "seniority": "mid"})  # no downgrade


def test_measure_script_with_mocked_call(tmp_path, monkeypatch):
    import sqlite3
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
    import measure_enrichment as me
    db = tmp_path / "s.db"
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE seeded_jobs (id INTEGER PRIMARY KEY, company TEXT, title TEXT, raw_description TEXT)")
    con.executemany("INSERT INTO seeded_jobs (company,title,raw_description) VALUES (?,?,?)",
                    [("A", f"t{i}", "d" * 300) for i in range(5)])
    con.commit(); con.close()
    seen = []

    async def fake(prompt, slot, client, timeout, max_output_tokens):
        seen.append("key_points" in prompt)
        return json.dumps([{"batch_id": 0, "seniority": "mid"}, {"batch_id": 1, "seniority": "mid"}]), {"in": 100, "out": 40}, 2.0
    monkeypatch.setattr(ax, "call_gemma_api", fake)
    monkeypatch.setenv("GEMINI_API_KEYS", "k" * 20)
    monkeypatch.setattr(sys, "argv", ["m", str(db), "--n", "4", "--batch-size", "2", "--model-limits", "m=100"])
    try:
        me.main()
    except SystemExit as e:
        assert e.code == 0
    assert seen == [False, False, True, True]
    jobs = me.load_jobs(str(db), 4)
    st = asyncio.run(me.run_variant(jobs, ax.SlotPool(api_keys=["k" * 20], models_config=[("m", 100)]), 2, False))
    assert st["in_per_job"] == 50 and st["out_per_job"] == 20 and st["sec_per_batch"] == 2.0 and st["fail_rate"] == 0
    st["batch_size"] = 2
    assert me.project(st, keys=2, model_limits={"m": 100}) == 400


def test_json_items_keeps_the_complete_objects_of_a_broken_array():
    from extractor import ai_extractor as ax
    text = '[{"batch_id": 0, "core_title": "A"}, {"batch_id": 1, "core_title": "B"}, {"batch_id": 2, "core_title": "C'
    assert [i["batch_id"] for i in ax._json_items(text)] == [0, 1]
    assert ax._json_items('[{"batch_id": 0}]') == [{"batch_id": 0}]
    try:
        ax._json_items("sorry, I cannot")
        assert False
    except ValueError:
        pass
