"""fetch_jd saves only text that passes jd_quality.assess. No network, no browser."""
import asyncio
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from backend.database import models
from backend.routers import jobs
from backend.services import browser_fetcher

URL = "https://careers.acme.example/job/1"
JD = ("About the role: you will build data pipelines with the platform team. "
      "Requirements: 3+ years of Python, experience with Spark, a bachelor's degree. ") * 4
CONSENT = "We use cookies to improve your experience. Accept all cookies. Manage consent preferences. Privacy notice."


def _fetch(db_session, fast_text, pw_text=""):
    db_session.add(models.Job(id=1, company="Acme", title="Data Engineer", url=URL, status="NEW"))
    db_session.commit()
    pw_calls = []

    async def fake_process(items, content_filter=None):
        return {URL: {"text": fast_text, "fingerprint": "", "liveness": "active"}}

    async def fake_pw(urls, timeout_per_url=20):
        pw_calls.append(urls)
        return {URL: pw_text} if pw_text else {}

    with patch.object(jobs, "process_jobs", fake_process), \
         patch.object(browser_fetcher, "fetch_jds_with_playwright", fake_pw):
        try:
            return asyncio.run(jobs.fetch_jd(1, db=db_session, current_user=None)), pw_calls
        except HTTPException as e:
            return e, pw_calls


def test_good_fast_text_is_saved_without_a_browser(db_session):
    res, pw = _fetch(db_session, JD)
    assert res["description"] == JD.strip() and pw == []


def test_banner_is_not_saved_and_falls_back_to_the_browser(db_session):
    res, pw = _fetch(db_session, CONSENT, pw_text=JD)
    assert res["description"] == JD.strip() and len(pw) == 1


def test_junk_from_both_tiers_is_rejected_not_saved(db_session):
    res, _ = _fetch(db_session, CONSENT, pw_text="Just a moment... Checking your browser before accessing the site.")
    assert isinstance(res, HTTPException) and res.status_code == 422
    assert db_session.get(models.Job, 1).description in (None, "")


def test_closed_posting_is_410_and_skips_the_browser(db_session):
    res, pw = _fetch(db_session, "Sorry, this job is no longer available. Search other openings at Acme.")
    assert isinstance(res, HTTPException) and res.status_code == 410 and pw == []
