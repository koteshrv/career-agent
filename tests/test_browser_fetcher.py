import asyncio
import pytest
from backend.services.browser_fetcher import _get_chrome_executable, fetch_jds_with_playwright, fetch_jds_with_playwright_sync

def test_chrome_executable_found():
    path = _get_chrome_executable()
    assert path is not None
    assert "chrome" in path.lower() or "chromium" in path.lower()

def test_fetch_jds_empty():
    res = asyncio.run(fetch_jds_with_playwright([]))
    assert res == {}

def test_fetch_jds_sync_empty():
    res = fetch_jds_with_playwright_sync([])
    assert res == {}

def test_fetch_jds_with_playwright_tcs():
    # TCS is an Angular client-side SPA
    tcs_url = "https://ibegin.tcsapps.com/candidate/next/en-IN/jobs/423639J"
    results = asyncio.run(fetch_jds_with_playwright([tcs_url], timeout_per_url=25))
    assert tcs_url in results
    text = results[tcs_url]
    assert len(text) > 100
    assert "Job Description" in text or "Developer" in text or "Experience" in text
