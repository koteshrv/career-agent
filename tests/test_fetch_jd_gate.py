"""fetch_jd and the sync both go detail -> HTTP -> browser through
jd_fetcher.fetch_jd_two_tier and save only text that passes clean_jd_text +
jd_quality.assess. No network, no browser, no node (the tiers are stubbed)."""
import asyncio
import json
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from backend.database import crud, models, schemas
from backend.routers import jobs
from backend.services import api_engine
from backend.services import jd_fetcher as jf

URL = "https://career10.successfactors.com/career?career_job_req_id=1&company=payu"
JD = ("About the role: you will build data pipelines with the platform team. "
      "Requirements: 3+ years of Python, experience with Spark, a bachelor's degree. ") * 4
CONSENT = "We use cookies to improve your experience. Accept all cookies. Manage consent preferences. Privacy notice."


@pytest.fixture(autouse=True)
def tiers(tmp_path, monkeypatch):
    """Stub every tier; tests set tiers.detail / .http / .pw and read tiers.calls."""
    class T:
        detail, http, pw, calls = None, (None, "uncertain"), (None, "uncertain"), []
    t = T()
    t.calls = []

    async def detail(url, company=None, title="", ats_provider=None):
        t.calls.append(("detail", ats_provider))
        return t.detail

    async def http(url, timeout=15.0):
        t.calls.append(("http", None))
        return t.http

    async def pw(url, timeout=40.0):
        t.calls.append(("pw", None))
        return t.pw

    async def process(items, content_filter=None):
        assert all(v for v in items.values()), "process_jobs must only get known text, never fetch"
        t.calls.append(("process", sorted(items)))
        return {u: {"text": v, "fingerprint": "ab" * 8, "liveness": "uncertain", "content_passed": True}
                for u, v in items.items()}

    monkeypatch.setattr(jf, "fetch_jd_detail", detail)
    monkeypatch.setattr(jf, "fetch_jd_http", http)
    monkeypatch.setattr(jf, "fetch_jd_playwright", pw)
    monkeypatch.setattr(jf, "_RULES_FILE", tmp_path / "rules.json")
    monkeypatch.setattr(jf, "_failed_http_companies", {})
    monkeypatch.setattr(jf, "_failed_http_domains", {})
    monkeypatch.setattr(jobs, "process_jobs", process)
    monkeypatch.setattr(api_engine, "process_jobs", process)
    return t


def _fetch(db_session):
    db_session.add(models.Job(id=1, company="PayU", title="Data Engineer", url=URL, status="NEW",
                              ats_provider="successfactors"))
    db_session.commit()
    try:
        return asyncio.run(jobs.fetch_jd(1, db=db_session, current_user=None))
    except HTTPException as e:
        return e


def test_detail_tier_runs_first_and_wins(db_session, tiers):
    tiers.detail, tiers.http = {"text": JD, "via": "successfactors"}, (CONSENT, "active")
    res = _fetch(db_session)
    assert res["description"] == JD
    assert [c[0] for c in tiers.calls] == ["detail", "process"]
    assert tiers.calls[0][1] == "successfactors"  # ats_provider reaches the detail tier
    assert db_session.get(models.Job, 1).fingerprint == "ab" * 8


def test_cookie_banner_is_not_saved_and_falls_back_to_the_browser(db_session, tiers):
    tiers.http, tiers.pw = (CONSENT, "active"), (JD, "active")
    res = _fetch(db_session)
    assert res["description"] == JD and ("pw", None) in tiers.calls


def test_junk_from_every_tier_is_rejected_not_saved(db_session, tiers):
    tiers.http, tiers.pw = (CONSENT, "active"), ("Just a moment... Checking your browser", "blocked")
    res = _fetch(db_session)
    assert isinstance(res, HTTPException) and res.status_code == 422
    assert db_session.get(models.Job, 1).description in (None, "")


def test_closed_posting_is_410_and_skips_the_browser(db_session, tiers):
    tiers.http = ("Sorry, this job is no longer available. Search other openings at PayU.", "active")
    res = _fetch(db_session)
    assert isinstance(res, HTTPException) and res.status_code == 410
    assert ("pw", None) not in tiers.calls


def test_final_detail_answer_stops_before_the_page_tiers(db_session, tiers):
    tiers.detail = {"text": "", "closed": False, "via": "oraclecloud", "final": True}
    res = _fetch(db_session)
    assert isinstance(res, HTTPException) and res.status_code == 422 and "source_empty" in res.detail
    assert [c[0] for c in tiers.calls] == ["detail"]


def test_escaped_markup_is_cleaned_before_judging(tiers):
    escaped = "&lt;p&gt;" + JD.replace(". ", ".&lt;/p&gt;&lt;p&gt;") + "&lt;/p&gt;"
    tiers.detail = {"text": escaped, "via": "phenom"}
    text, status = asyncio.run(jf.fetch_jd_two_tier(URL, company="PayU", title="Data Engineer"))
    assert status == "active" and "&lt;" not in text and "<p>" not in text


def test_sync_uses_the_detail_tier_and_never_stores_junk(db_session, tiers):
    crud.update_settings(db_session, schemas.SettingsBase(gemini_api_key="k"))
    db_session.add_all([
        models.Job(company="PayU", title="Data Engineer", url=URL, ats_provider="successfactors"),
        models.Job(company="Acme", title="Engineer", url="https://acme.example/2"),
    ])
    db_session.commit()

    async def detail(url, company=None, title="", ats_provider=None):
        return {"text": JD, "via": "successfactors"} if url == URL else None
    tiers.http = (CONSENT, "active")  # Acme: only a cookie banner over HTTP, nothing in the browser

    with patch.object(jf, "fetch_jd_detail", detail), \
         patch.object(api_engine.agent, "extract_resume_text", return_value="resume"), \
         patch.object(api_engine.agent, "batch_evaluate_jobs", side_effect=lambda chunk, *a: [
             {"id": j["id"], "match_score": 70, "cleaned_job_description": j["description"]} for j in chunk]) as evaluate, \
         patch.object(api_engine.notifications, "notify_matches"):
        api_engine.bulk_evaluate_jobs(db_session, [{"url": URL}, {"url": "https://acme.example/2"}])

    payu, acme = (db_session.query(models.Job).filter_by(url=u).one() for u in (URL, "https://acme.example/2"))
    assert payu.description == JD
    # Junk not stored (nor the "Role: X at Y" placeholder it was scored on), job not declared dead.
    assert acme.description is None and acme.status == "NEW" and acme.match_score == 70
    sent = {j["company"]: j["description"] for j in evaluate.call_args.args[0]}
    assert sent["PayU"] == JD and CONSENT not in sent["Acme"]
