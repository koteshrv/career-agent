"""Unit tests for scripts/probe_boards.py — no network."""
import json

import pytest

from scripts.probe_boards import (
    build_entry,
    emit,
    existing_slugs,
    load_candidates,
    load_probed,
    parse_response,
    probe_url,
)


# ------------------------------------------------------- response parsing ----

def test_parse_greenhouse():
    r = parse_response("greenhouse", {"jobs": [{"id": 1}, {"id": 2}]}, "stripe")
    assert r == {"ok": True, "jobs": 2, "name": "stripe", "error": None}


def test_parse_lever():
    r = parse_response("lever", [{"text": "SWE"}], "spotify")
    assert r["ok"] and r["jobs"] == 1 and r["name"] == "spotify"


def test_parse_lever_rejects_non_list():
    with pytest.raises(ValueError):
        parse_response("lever", {"ok": False, "error": "Document not found"}, "x")


def test_parse_ashby():
    r = parse_response("ashby", {"jobs": [{}] * 5, "apiVersion": "1"}, "openai")
    assert r["ok"] and r["jobs"] == 5


def test_parse_smartrecruiters_live():
    data = {"totalFound": 699,
            "content": [{"company": {"identifier": "ServiceNow", "name": "ServiceNow"}}]}
    r = parse_response("smartrecruiters", data, "servicenow")
    assert r == {"ok": True, "jobs": 699, "name": "ServiceNow", "error": None}


def test_parse_smartrecruiters_empty_is_not_ok():
    # SR returns 200 + totalFound 0 for unknown companies too.
    r = parse_response("smartrecruiters", {"totalFound": 0, "content": []}, "visa")
    assert not r["ok"] and r["jobs"] == 0 and r["error"]


def test_parse_workable():
    r = parse_response("workable", {"name": "Netguru", "jobs": [{}] * 33}, "netguru")
    assert r == {"ok": True, "jobs": 33, "name": "Netguru", "error": None}


def test_parse_malformed_raises():
    for platform in ("greenhouse", "ashby", "workable"):
        with pytest.raises(ValueError):
            parse_response(platform, {"unexpected": True}, "x")
    with pytest.raises(ValueError):
        parse_response("smartrecruiters", {"content": []}, "x")


def test_probe_urls():
    assert probe_url("greenhouse", "stripe") == \
        "https://boards-api.greenhouse.io/v1/boards/stripe/jobs"
    assert probe_url("lever", "spotify") == \
        "https://api.lever.co/v0/postings/spotify?mode=json"
    assert probe_url("ashby", "openai") == \
        "https://api.ashbyhq.com/posting-api/job-board/openai"
    assert "api.smartrecruiters.com/v1/companies/ServiceNow/postings" in \
        probe_url("smartrecruiters", "ServiceNow")
    assert "apply.workable.com/api/v1/widget/accounts/netguru" in \
        probe_url("workable", "netguru")


# ----------------------------------------------------------- file loading ----

def test_load_candidates_dedupes_and_validates(tmp_path):
    f = tmp_path / "candidates-greenhouse.jsonl"
    f.write_text("\n".join([
        json.dumps({"platform": "greenhouse", "slug": "stripe", "source": "cdx", "url": "u"}),
        json.dumps({"platform": "greenhouse", "slug": "Stripe", "source": "cdx", "url": "u"}),
        json.dumps({"platform": "greenhouse", "slug": "../evil", "source": "cdx", "url": "u"}),
        json.dumps({"platform": "lever", "slug": "wrongfile", "source": "cdx", "url": "u"}),
        "not json",
        json.dumps({"platform": "greenhouse", "slug": "airbnb", "source": "sitemap", "url": "u"}),
    ]) + "\n")
    out = load_candidates(tmp_path, ["greenhouse", "lever"])
    assert out == [("greenhouse", "stripe"), ("greenhouse", "airbnb")]


def test_load_probed_last_record_wins(tmp_path):
    f = tmp_path / "probed.jsonl"
    f.write_text("\n".join([
        json.dumps({"platform": "lever", "slug": "x", "ok": False, "jobs": 0}),
        json.dumps({"platform": "lever", "slug": "x", "ok": True, "jobs": 7}),
    ]) + "\n")
    probed = load_probed(f)
    assert probed[("lever", "x")]["jobs"] == 7


# ------------------------------------------------------------------ emit -----

PROVIDERS_SAMPLE = [
    {"company": "Stripe", "provider": "greenhouse",
     "api": "https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=true",
     "domain": "fintech-payments"},
    {"company": "Meesho", "provider": "lever",
     "api": "https://api.lever.co/v0/postings/meesho", "domain": "ecommerce-retail"},
    {"company": "Visa", "url": "https://careers.smartrecruiters.com/Visa",
     "domain": "fintech-payments"},
]


def test_existing_slugs_from_providers_sample():
    slugs = existing_slugs(PROVIDERS_SAMPLE)
    assert ("greenhouse", "stripe") in slugs
    assert ("lever", "meesho") in slugs
    assert ("smartrecruiters", "visa") in slugs


def test_build_entry_shapes_mirror_providers_json():
    gh = build_entry("greenhouse", "newco", "NewCo", 12)
    assert gh == {"company": "NewCo", "provider": "greenhouse",
                  "api": "https://boards-api.greenhouse.io/v1/boards/newco/jobs?content=true",
                  "tier": "enumerated", "jobs_found": 12}
    lv = build_entry("lever", "acme", "acme", 3)
    assert lv["api"] == "https://api.lever.co/v0/postings/acme" and lv["provider"] == "lever"
    ab = build_entry("ashby", "openai", "openai", 800)
    assert ab["url"] == "https://jobs.ashbyhq.com/openai" and ab["provider"] == "ashby"
    sr = build_entry("smartrecruiters", "ServiceNow", "ServiceNow", 699)
    assert sr["url"] == "https://careers.smartrecruiters.com/ServiceNow"
    wk = build_entry("workable", "netguru", "Netguru", 33)
    assert wk["url"] == "https://apply.workable.com/netguru/"
    for e in (gh, lv, ab, sr, wk):
        assert e["tier"] == "enumerated" and isinstance(e["jobs_found"], int)


def test_emit_filters_excludes_curated_and_sorts():
    probed = {
        ("greenhouse", "stripe"): {"platform": "greenhouse", "slug": "stripe",
                                   "ok": True, "jobs": 50, "name": "Stripe"},  # curated
        ("greenhouse", "newco"): {"platform": "greenhouse", "slug": "newco",
                                  "ok": True, "jobs": 5, "name": "NewCo"},
        ("lever", "dead"): {"platform": "lever", "slug": "dead",
                            "ok": False, "jobs": 0, "name": "dead"},
        ("lever", "empty"): {"platform": "lever", "slug": "empty",
                             "ok": True, "jobs": 0, "name": "empty"},
        ("ashby", "openai"): {"platform": "ashby", "slug": "openai",
                              "ok": True, "jobs": 800, "name": "openai"},
    }
    entries = emit(probed, PROVIDERS_SAMPLE)
    assert [e["company"] for e in entries] == ["openai", "NewCo"]
    assert entries[0]["jobs_found"] == 800  # sorted desc
