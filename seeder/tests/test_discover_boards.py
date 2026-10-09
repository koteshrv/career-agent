"""Unit tests for scripts/discover_boards.py — no network, tiny inline fixtures."""
import gzip
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from discover_boards import (  # noqa: E402
    CandidateSink,
    extract_slug,
    parse_sitemap,
    parse_sr_robots,
)


# ------------------------------------------------------------ extract_slug

@pytest.mark.parametrize("url,expected", [
    # greenhouse
    ("https://boards.greenhouse.io/airbnb", ("greenhouse", "airbnb")),
    ("https://boards.greenhouse.io/airbnb/jobs/12345", ("greenhouse", "airbnb")),
    ("https://job-boards.greenhouse.io/datadog", ("greenhouse", "datadog")),
    ("https://boards.greenhouse.io/embed/job_board?for=stripe",
     ("greenhouse", "stripe")),
    ("http://boards.greenhouse.io/embed/job_app?for=stripe&token=1",
     ("greenhouse", "stripe")),
    # lever
    ("https://jobs.lever.co/netflix", ("lever", "netflix")),
    ("https://jobs.lever.co/netflix/abc-123-def?lever-origin=applied",
     ("lever", "netflix")),
    # ashby (URL-decoded, spaces allowed)
    ("https://jobs.ashbyhq.com/openai", ("ashby", "openai")),
    ("https://jobs.ashbyhq.com/Sardine%20AI/form", ("ashby", "Sardine AI")),
    # smartrecruiters
    ("https://careers.smartrecruiters.com/Visa/123-engineer",
     ("smartrecruiters", "Visa")),
    # workable
    ("https://apply.workable.com/acme-corp/", ("workable", "acme-corp")),
    ("https://apply.workable.com/acme-corp/j/ABCDEF123/", ("workable", "acme-corp")),
])
def test_extract_slug_valid(url, expected):
    assert extract_slug(url) == expected


@pytest.mark.parametrize("url", [
    "https://boards.greenhouse.io/",                       # no slug
    "https://boards.greenhouse.io/embed/job_board",        # embed w/o for=
    "https://jobs.lever.co/",                              # bare host
    "https://jobs.workable.com/search/albania/design-jobs",  # wrong host
    "https://apply.workable.com/api/v3/accounts",          # platform path
    "https://jobs.ashbyhq.com/..%2f..%2fetc",              # bad charset
    "https://boards.greenhouse.io/%2e%2e/evil",            # decodes invalid
    "https://example.com/boards.greenhouse.io/fake",       # unrelated host
])
def test_extract_slug_rejected(url):
    assert extract_slug(url) is None


# ------------------------------------------------------------ sitemap parsing

URLSET = b"""<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://apply.workable.com/acme/</loc></url>
  <url><loc> https://apply.workable.com/globex/ </loc></url>
</urlset>"""

SITEMAPINDEX = b"""<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://x.example/sitemap-1.xml</loc></sitemap>
  <sitemap><loc>https://x.example/sitemap-2.xml.gz</loc></sitemap>
</sitemapindex>"""


def test_parse_sitemap_urlset():
    children, pages = parse_sitemap(URLSET)
    assert children == []
    assert pages == ["https://apply.workable.com/acme/",
                     "https://apply.workable.com/globex/"]


def test_parse_sitemap_index():
    children, pages = parse_sitemap(SITEMAPINDEX)
    assert pages == []
    assert children == ["https://x.example/sitemap-1.xml",
                        "https://x.example/sitemap-2.xml.gz"]


def test_parse_sitemap_gzipped():
    _, pages = parse_sitemap(gzip.compress(URLSET))
    assert len(pages) == 2


# ------------------------------------------------------------ SR robots

def test_parse_sr_robots():
    text = (
        "User-agent: *\n"
        "Sitemap: https://www.smartrecruiters.com/sitemap.xml\n"
        "Disallow: /AveryDennison/*\n"
        "disallow: /control4/*\n"
        "Disallow: /profile*\n"          # not a company pattern
        "Disallow: /\n"                  # not a company pattern
    )
    assert parse_sr_robots(text) == ["AveryDennison", "control4"]


# ------------------------------------------------------------ sink / resume

def test_sink_dedupes_and_resumes(tmp_path):
    sink = CandidateSink(tmp_path)
    assert sink.add("lever", "netflix", "cdx", "https://jobs.lever.co/netflix")
    assert not sink.add("lever", "netflix", "cdx", "https://jobs.lever.co/netflix/x")
    assert sink.add("ashby", "netflix", "cdx", "https://jobs.ashbyhq.com/netflix")

    # resume: a fresh sink over the same dir sees prior slugs
    sink2 = CandidateSink(tmp_path)
    assert not sink2.add("lever", "netflix", "cdx", "u")
    assert sink2.add("lever", "other", "cdx", "u")

    lines = (tmp_path / "candidates-lever.jsonl").read_text().splitlines()
    recs = [json.loads(l) for l in lines]
    assert [r["slug"] for r in recs] == ["netflix", "other"]
    assert all(set(r) == {"platform", "slug", "source", "url"} for r in recs)


# ------------------------------------------------------------ cdx end-to-end

def test_run_cdx_offline(tmp_path, monkeypatch):
    """Full CDX path against a mock transport: collinfo, page count,
    pagination, 503 retry, resume state. No network."""
    import httpx

    import discover_boards as db

    monkeypatch.setattr(db.time, "sleep", lambda s: None)
    calls = {"page0": 0}

    def handler(request):
        q = dict(request.url.params)
        if str(request.url).endswith("collinfo.json"):
            return httpx.Response(200, json=[
                {"id": "CC-1", "cdx-api": "https://idx.test/CC-1-index"}])
        if q.get("showNumPages") == "true":
            return httpx.Response(200, text=json.dumps({"pages": 2}) + "\n")
        if q.get("page") == "0":
            calls["page0"] += 1
            if calls["page0"] == 1:  # first attempt 503s -> retried
                return httpx.Response(503)
            return httpx.Response(200, text="\n".join(
                json.dumps({"url": u}) for u in [
                    "https://jobs.lever.co/netflix",
                    "https://jobs.lever.co/netflix/job-123",  # dupe slug
                    "https://jobs.lever.co/spotify",
                ]))
        return httpx.Response(200, text=json.dumps(
            {"url": "https://jobs.lever.co/figma"}))

    client = httpx.Client(transport=httpx.MockTransport(handler))
    sink = CandidateSink(tmp_path)
    db.run_cdx(client, sink, ["lever"], max_pages=None, num_crawls=1)

    assert sink.totals()["lever"] == 3  # netflix, spotify, figma
    assert calls["page0"] == 2  # the 503 was retried
    state = json.loads((tmp_path / "cdx_state.json").read_text())
    assert sorted(p for _, _, p in state) == [0, 1]

    # resume: done pages are skipped, nothing double-counted
    pages_before = calls["page0"]
    db.run_cdx(client, sink, ["lever"], max_pages=None, num_crawls=1)
    assert sink.totals()["lever"] == 3
    assert calls["page0"] == pages_before
