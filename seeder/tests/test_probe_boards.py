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


# ------------------------------------------- recruitee / teamtailor / ... ----

from scripts.probe_boards import INDIA_RE, SUBDOMAIN_PLATFORMS  # noqa: E402

RECRUITEE = {"offers": [
    {"title": "VFX Coordinator", "company_name": "Framestore", "location": "London, UK",
     "country_code": "GB"},
    {"title": "Compositor", "company_name": "Framestore", "city": "Mumbai",
     "country": "India", "country_code": "IN"},
    {"title": "Runner", "company_name": "Framestore", "city": "Pune", "country_code": "IN"},
]}


def test_parse_recruitee():
    r = parse_response("recruitee", RECRUITEE, "framestore")
    assert r["ok"] and r["jobs"] == 3 and r["name"] == "Framestore"
    assert r["india"] == 2 and r["title"] == "VFX Coordinator"
    assert "Mumbai" in r["loc"]


def test_parse_recruitee_rejects_non_offers():
    with pytest.raises(ValueError):
        parse_response("recruitee", {"error": "x"}, "x")
    with pytest.raises(ValueError):
        parse_response("recruitee", [], "x")


def test_parse_recruitee_empty_board_is_ok_zero():
    r = parse_response("recruitee", {"offers": []}, "acme")
    assert r["ok"] and r["jobs"] == 0 and r["name"] == "acme"


TEAMTAILOR = """<?xml version="1.0"?>
<rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel>
<title>Luminor &amp; Co</title><link>https://x.teamtailor.com/jobs</link>
<item><title>Lending Advisor</title><link>https://x.teamtailor.com/jobs/1</link>
<tt:locations><tt:location><tt:city>Riga</tt:city><tt:country>Latvia</tt:country></tt:location></tt:locations></item>
<item><title>Engineer</title><link>https://x.teamtailor.com/jobs/2</link>
<tt:locations><tt:location><tt:city>Bengaluru</tt:city><tt:country>India</tt:country></tt:location></tt:locations></item>
</channel></rss>"""


def test_parse_teamtailor():
    r = parse_response("teamtailor", TEAMTAILOR, "x")
    assert r["ok"] and r["jobs"] == 2 and r["name"] == "Luminor & Co"
    assert r["india"] == 1 and r["title"] == "Lending Advisor"


def test_parse_teamtailor_rejects_generic_200():
    with pytest.raises(ValueError):
        parse_response("teamtailor", "<html><body>Teamtailor</body></html>", "www")


def test_parse_teamtailor_empty_feed():
    r = parse_response("teamtailor", '<rss version="2.0"><channel><title>Co</title></channel></rss>', "co")
    assert r["ok"] and r["jobs"] == 0 and r["name"] == "Co"


PERSONIO = """<?xml version="1.0" encoding="UTF-8"?>
<workzag-jobs>
<position><id>1</id><subcompany>LEONINE Distribution GmbH</subcompany><office>M&#252;nchen</office>
<name>Booker</name>
<jobDescriptions><jobDescription><name>About</name><value><![CDATA[<p>text </position> trap</p>]]></value></jobDescription></jobDescriptions>
</position>
<position><id>2</id><subcompany>LEONINE Distribution GmbH</subcompany><office>Pune</office>
<additionalOffices><office>Berlin</office></additionalOffices><name><![CDATA[Dev & Ops]]></name></position>
</workzag-jobs>"""


def test_parse_personio():
    for plat in ("personio_de", "personio_com"):
        r = parse_response(plat, PERSONIO, "leonine")
        assert r["ok"] and r["jobs"] == 2          # CDATA "</position>" must not split
        assert r["name"] == "LEONINE Distribution GmbH"
        assert r["title"] == "Booker" and r["india"] == 1
        assert "München" in r["loc"]


def test_parse_personio_rejects_generic_200():
    with pytest.raises(ValueError):
        parse_response("personio_de", "<html>Not found</html>", "x")


SOFTGARDEN = """<html><head><meta name="author" content="softgarden e-recruiting GmbH"><title>Karriere Board | Bundesdruckerei-Gruppe</title></head><body>
<div class="matchElement matchHeadline"></div>
<div class="matchElement" id="job_id_61033272"><div class="matchValue title">
<a href="../../job/61033272/ref?l=de">Referent &amp; Co</a></div>
<span class="location-view-item">Berlin</span><span class="location-view-item">Pune</span></div>
<div class="matchElement" id="job_id_2"><div class="matchValue title">
<a href="../../job/2/x">Second</a></div></div>
</body></html>"""


def test_parse_softgarden():
    r = parse_response("softgarden", SOFTGARDEN, "bundesdruckerei")
    assert r["ok"] and r["jobs"] == 2 and r["name"] == "Bundesdruckerei-Gruppe"
    assert r["title"] == "Referent & Co" and r["india"] == 1


def test_parse_softgarden_empty_widget_and_generic_page():
    empty = "<html><title>Jobs | Acme</title><meta name=author content=softgarden></html>"
    r = parse_response("softgarden", empty, "acme")
    assert r["ok"] and r["jobs"] == 0 and r["name"] == "Acme"
    with pytest.raises(ValueError):
        parse_response("softgarden", "<html><title>Error</title></html>", "x")


def test_new_probe_urls():
    assert probe_url("recruitee", "framestore") == "https://framestore.recruitee.com/api/offers/"
    assert probe_url("teamtailor", "luminorbank") == "https://luminorbank.teamtailor.com/jobs.rss"
    assert probe_url("personio_de", "leonine") == "https://leonine.jobs.personio.de/xml"
    assert probe_url("personio_com", "gnosis") == "https://gnosis.jobs.personio.com/xml"
    assert probe_url("softgarden", "renk-group") == "https://renk-group.softgarden.io/de/widgets/jobs"


def test_india_regex():
    assert INDIA_RE.search("Remote job, India")
    assert INDIA_RE.search("Bengaluru, Karnataka")
    assert not INDIA_RE.search("Indianapolis, IN")
    assert not INDIA_RE.search("Berlin; Munich")


def test_load_candidates_subdomain_slugs_are_dns_labels(tmp_path):
    f = tmp_path / "candidates-recruitee.jsonl"
    f.write_text("\n".join(json.dumps({"platform": "recruitee", "slug": s}) for s in
                           ["Acme", "acme", "a.b", "under_score", "ok-name"]) + "\n")
    assert load_candidates(tmp_path, ["recruitee"]) == [("recruitee", "acme"), ("recruitee", "ok-name")]


def test_build_entry_new_platforms_use_careers_url():
    exp = {
        "recruitee": ("recruitee", "https://x.recruitee.com"),
        "teamtailor": ("teamtailor", "https://x.teamtailor.com"),
        "personio_de": ("personio", "https://x.jobs.personio.de"),
        "personio_com": ("personio", "https://x.jobs.personio.com"),
        "softgarden": ("softgarden", "https://x.softgarden.io/de/widgets/jobs"),
    }
    assert set(exp) == SUBDOMAIN_PLATFORMS
    for plat, (prov, url) in exp.items():
        e = build_entry(plat, "x", "X Co", 4)
        assert e == {"company": "X Co", "provider": prov, "careers_url": url,
                     "tier": "enumerated", "jobs_found": 4}


def test_existing_slugs_new_platforms_case_insensitive():
    prov = [{"company": "A", "provider": "personio", "careers_url": "https://Acme.jobs.personio.de"},
            {"company": "B", "provider": "recruitee", "careers_url": "https://b.recruitee.com"}]
    s = existing_slugs(prov)
    assert ("personio_de", "acme") in s and ("recruitee", "b") in s
    assert ("personio_com", "acme") not in s


def test_is_transient():
    from scripts.probe_boards import is_transient
    assert is_transient({"ok": False, "error": "PoolTimeout: "})
    assert is_transient({"ok": False, "error": "http 503"})
    for e in ("404", "410", "http 302", "parse: x"):
        assert not is_transient({"ok": False, "error": e})
    assert not is_transient({"ok": True, "error": None})


def test_emit_dedupes_personio_com_when_de_exists():
    probed = {
        ("personio_de", "acme"): {"platform": "personio_de", "slug": "acme", "ok": True, "jobs": 4, "name": "Acme"},
        ("personio_com", "acme"): {"platform": "personio_com", "slug": "acme", "ok": True, "jobs": 4, "name": "Acme"},
        ("personio_com", "only"): {"platform": "personio_com", "slug": "only", "ok": True, "jobs": 2, "name": "Only"},
    }
    urls = sorted(e["careers_url"] for e in emit(probed, []))
    assert urls == ["https://acme.jobs.personio.de", "https://only.jobs.personio.com"]


def test_consecutive_block_threshold(tmp_path):
    import asyncio
    from scripts.probe_boards import BLOCK_AFTER, Prober

    async def run():
        probed_file = tmp_path / "probed.jsonl"
        prober = Prober(probed_file, rps=0)
        host = "boards-api.greenhouse.io"

        async def mock_get_json_403(client, url, text=False):
            return 403, None

        # A single 403 must not block the host
        prober.get_json = mock_get_json_403
        await prober.probe_one(None, "greenhouse", "company-1")
        assert host not in prober.blocked_hosts
        assert prober.consec[host] == 1

        # A subsequent 200 resets the counter
        async def mock_get_json_200(client, url, text=False):
            return 200, {"jobs": []}

        prober.get_json = mock_get_json_200
        await prober.probe_one(None, "greenhouse", "company-2")
        assert host not in prober.blocked_hosts
        assert prober.consec[host] == 0

        # Consecutive blocks up to BLOCK_AFTER - 1 still keep host unblocked
        prober.get_json = mock_get_json_403
        for i in range(BLOCK_AFTER - 1):
            await prober.probe_one(None, "greenhouse", f"company-403-{i}")
            assert host not in prober.blocked_hosts
            assert prober.consec[host] == i + 1

        # The BLOCK_AFTER-th consecutive failure blocks the host
        await prober.probe_one(None, "greenhouse", f"company-403-{BLOCK_AFTER}")
        assert host in prober.blocked_hosts

    asyncio.run(run())
