"""The India gate (database.geo.india_gate): only jobs in India, or remote and open to India,
are fetched, enriched and pushed."""
import asyncio
import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database.db import SeededJob, init_db, retier_open_rows, upsert_job
from database.geo import company_presence, india_gate, india_gate_rule, infer_country, jd_tier

KEEP, DROP, NEED = "keep", "drop", "need_jd"

LOCATIONS = [
    # Indian places, including the cities the old hand-made list missed
    ("Bengaluru, India", KEEP), ("BANGALORE", KEEP), ("Bengaluru, IND-29, IND, 560035", KEEP),
    ("Ludhiana", KEEP), ("Mohali", KEEP), ("Thane", KEEP), ("Ernakulam", KEEP), ("Rajkot", KEEP),
    ("Bidhan Nagar", KEEP), ("Gautam Buddha Nagar, India", KEEP), ("Thāne", KEEP), ("Karnataka", KEEP),
    ("IN-KA", KEEP), ("Noida, Uttar Pradesh, India · Hybrid", KEEP), ("Pune, IN", KEEP), ("Chennai, TN", KEEP),
    ("Bombay", KEEP), ("Gurgaon", KEEP), ("Madras", KEEP), ("Calcutta", KEEP), ("Trivandrum", KEEP),
    ("Vizag", KEEP), ("Cochin", KEEP), ("Navi Mumbai(MA)", KEEP), ("Bengaluru, Noida - MT", KEEP),
    ("SEZ-1, Pune", KEEP), ("COMMERZ III, OBEROI GARDEN CITY", KEEP),
    # several locations: one Indian segment is enough
    ("Bengaluru · Austin, TX", KEEP), ("San Francisco, CA; Hyderabad, Telangana, India", KEEP),
    ("Chennai, Tamil Nadu (also Bangalore, Hyderabad, Singapore)", KEEP), ("北京/Bengaluru", KEEP),
    # collisions: a named foreign country or US state wins over an Indian name
    ("Hyderabad, Pakistan", DROP), ("Hyderabad, Sindh", DROP), ("Delhi, NY", DROP), ("Delhi, Ontario", DROP),
    ("Salem, OR", DROP), ("Winston-Salem, NC", DROP), ("Kota Kinabalu", DROP), ("Bali, Indonesia", DROP),
    ("Bali", DROP), ("Lahore, Punjab", DROP), ("Quezon City, NCR, Philippines", DROP), ("Cambridge, MA", DROP),
    ("Cambridge", DROP), ("Surat Thani", DROP), ("Fishers, IN", DROP), ("Fort Wayne, Ind.", DROP),
    ("Bari, Italy", DROP),
    # ambiguous Indian names: only with Indian context
    ("Salem", NEED), ("Kota", NEED), ("Mango", NEED), ("Punjab", NEED), ("NCR", NEED), ("IN", NEED),
    ("Salem, Tamil Nadu", KEEP), ("Kota, Rajasthan", KEEP), ("Salem 636001", KEEP), ("Mohali, Punjab", KEEP),
    # scripts: Indian scripts are India, other non-Latin scripts are not
    ("मुंबई", KEEP), ("சென்னை", KEEP), ("హైదరాబాద్", KEEP), ("ಬೆಂಗಳೂರು", KEEP), ("കൊച്ചി", KEEP),
    ("কলকাতা", KEEP), ("અમદાવાદ", KEEP), ("ਲੁਧਿਆਣਾ", KEEP), ("ଭୁବନେଶ୍ୱର", KEEP),
    ("ঢাকা", DROP), ("काठमाडौं, नेपाल", DROP), ("北京", DROP), ("서울", DROP), ("東京", DROP), ("Москва", DROP),
    ("دبي", DROP), ("תל אביב", DROP), ("กรุงเทพ", DROP), ("Αθήνα", DROP),
    # foreign codes and cities
    ("CHN-190, CHN", DROP), ("JPN - TOKYO", DROP), ("München, BY, DEU, 80809", DROP), ("Austin, TX", DROP),
    ("London", DROP), ("Neuilly-sur-Seine", DROP), ("GBR - ANY CITY", DROP),
    # no usable location
    ("Unknown", NEED), ("", NEED), (None, NEED), ("2 Locations", NEED), ("Multiple Locations", NEED),
    ("Multiple Cities · Hybrid", NEED), ("N/A", NEED),
    # remote
    ("Remote - India", KEEP), ("Bengaluru (Remote)", KEEP), ("Remote, APAC", KEEP), ("Remote - Worldwide", KEEP),
    ("Anywhere", KEEP), ("Remote, Global", KEEP), ("Remote (EMEA)", DROP), ("Remote - US", DROP),
    ("USA (Remote)", DROP), ("Ukraine (Remote)", DROP), ("Remote - London", DROP), ("Remote - Southeast Asia", DROP),
    ("Remote", DROP),
]


@pytest.mark.parametrize("location,want", LOCATIONS)
def test_listing_stage(location, want):
    assert india_gate(location) == want, india_gate_rule(location)


@pytest.mark.parametrize("location,company,want", [
    ("Remote", True, KEEP), ("Remote · Remote", True, KEEP), ("Remote WFH", True, KEEP),
    ("Remote", False, DROP), ("Bethesda Remote", True, DROP), ("NYC or Remote", True, DROP),
    ("Remote (EMEA)", True, DROP),
])
def test_plain_remote_needs_a_company_hiring_in_india(location, company, want):
    assert india_gate(location, company_has_india=company) == want


@pytest.mark.parametrize("jd,company,want", [
    ("Fully remote role. You must be based in the US.", True, DROP),
    ("This is a remote role open to candidates across India.", False, KEEP),
    ("Location: Pune, India", False, KEEP),
    ("We are hiring engineers who love Go.", True, KEEP),
    ("We are hiring engineers who love Go.", False, DROP),
])
def test_remote_judged_on_the_jd(jd, company, want):
    assert india_gate("Remote", jd_text=jd, company_has_india=company) == want


@pytest.mark.parametrize("jd,detail,want", [
    ("Location: Pune, Maharashtra\nWe build things.", None, KEEP),
    ("<p><strong>Job Location:</strong> Bengaluru</p>", None, KEEP),
    ("### Location\n\nHyderabad, Telangana\n", None, KEEP),
    ("You will be based out of Chennai.", None, KEEP),
    ("Location: Pune; Austin, TX\nCountry: India", None, KEEP),
    ("Location: London, United Kingdom", None, DROP),
    ("Location: Hyderabad, Pakistan", None, DROP),
    ("We have offices in Bengaluru, London and New York.", None, DROP),  # boilerplate, not where the job is
    ("", ["Pune, Maharashtra, India", "Austin, TX"], KEEP),
    ("", ["Austin, TX", "London"], DROP),
    ("", [], DROP),
    (None, None, NEED),
])
def test_no_location_is_decided_by_the_jd_and_detail_locations(jd, detail, want):
    assert india_gate("2 Locations", jd_text=jd, detail_locations=detail) == want


def test_india_only_company_keeps_small_towns():
    assert india_gate("Chorasi") == DROP                                  # not in the place list
    assert india_gate("Chorasi", company_india_only=True) == KEEP          # a bank's branch town
    assert india_gate("Salem", company_india_only=True) == KEEP
    assert india_gate("London", company_india_only=True) == DROP
    assert company_presence([("Pune, India", 25), ("Chorasi", 3)]) == (True, True)
    assert company_presence([("Pune, India", 25), ("Austin, TX", 1)]) == (True, False)
    assert company_presence([("Pune, India", 5)]) == (True, False)          # too few to tell
    assert company_presence([("Remote - US", 1), ("Pune, India", 30)]) == (True, False)
    assert company_presence([("London", 3)]) == (False, False)


def test_jd_tier_follows_the_gate_and_widened_targets():
    assert jd_tier("Pune, India", {"IN"}) == 1
    assert jd_tier("Unknown", {"IN"}) == 2
    assert jd_tier("Unknown", {"IN"}, "Location: Austin, TX", []) == 3
    assert jd_tier("Austin, TX", {"IN"}) == 3
    assert jd_tier("Austin, TX", {"IN", "US"}) == 2
    assert jd_tier("Remote (EMEA)", {"IN", "EMEA"}) == 2


def test_infer_country_uses_the_india_place_list():
    assert infer_country("Ludhiana")[0] == "IN"
    assert infer_country("Hyderabad, Pakistan")[0] is None
    assert infer_country("Delhi, NY")[0] == "US"
    assert infer_country("Fishers, IN")[0] is None
    assert infer_country("Pune, IN")[0] == "IN"


# ---------------------------------------------------------------------------
# runner / db wiring
# ---------------------------------------------------------------------------
def _db():
    return init_db(os.path.join(tempfile.mkdtemp(), "t.db"))


def _job(fp, location, company="Acme", **kw):
    return {"fingerprint": fp, "company": company, "title": "Engineer", "url": f"https://acme.example/{fp}",
            "location": location, "provider": "greenhouse", **kw}


def test_split_by_tier_drops_foreign_and_plain_remote(monkeypatch):
    sf = _db()
    monkeypatch.setattr(runner, "_target_countries", {"IN"})
    jobs = [_job("in", "Pune, India"), _job("us", "Austin, TX"), _job("unk", "2 Locations"),
            _job("rem", "Remote"), _job("rem2", "Remote", company="Solo")]
    fetch = runner.split_by_tier(sf, jobs)
    assert {j["fingerprint"]: j["jd_tier"] for j in fetch} == {"in": 1, "unk": 2, "rem": 1}  # Acme hires in Pune
    with sf() as s:
        assert {r.fingerprint: (r.status, r.jd_tier) for r in s.query(SeededJob)} == {
            "us": ("listed", 3), "rem2": ("listed", 3)}


def _run_worker(sf, jobs, fake_fetch):
    async def go():
        q = asyncio.Queue()
        for j in jobs:
            await q.put(j)
        await q.put(None)
        await runner.job_worker(1, q, runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0), sf,
                                None, None, [], len(jobs), {"done": 0}, asyncio.Lock(), mode="fetch_only")

    real = runner.fetch_jd_two_tier
    runner.fetch_jd_two_tier = fake_fetch
    try:
        asyncio.run(go())
    finally:
        runner.fetch_jd_two_tier = real
    with sf() as s:
        return {r.fingerprint: (r.status, r.jd_tier) for r in s.query(SeededJob)}


JD = ("About the role: you will build data pipelines and services with the platform team. "
      "Requirements: 3+ years of Python, experience with Spark, a bachelor's degree. ") * 3


def test_worker_judges_a_location_less_job_on_its_detail_locations_and_jd(monkeypatch):
    sf = _db()
    monkeypatch.setattr(runner, "_target_countries", {"IN"})

    async def fake(url, info=None, **kw):
        if url.endswith("/wd-in"):
            info["locations"] = ["Pune, Maharashtra, India"]
        if url.endswith("/wd-us"):
            info["locations"] = ["Austin, TX"]
        return (JD + ("Location: Chennai" if url.endswith("/jd-in") else "")), "active"

    jobs = runner.split_by_tier(sf, [_job(fp, "3 Locations") for fp in ("wd-in", "wd-us", "jd-in", "none")])
    rows = _run_worker(sf, jobs, fake)
    assert rows == {"wd-in": ("fetched", 1), "jd-in": ("fetched", 1), "wd-us": ("listed", 3), "none": ("listed", 3)}


def test_retier_sets_aside_stored_rows_outside_india_but_keeps_requests():
    sf = _db()
    for fp, loc, status, tier, text in (
            ("in", "Pune, India", "fetched", None, JD), ("us", "Austin, TX", "fetched", None, JD),
            ("us-old", "Austin, TX", "discovered", None, None), ("asked", "Berlin, Germany", "discovered", 3, None),
            ("unk-in", "Unknown", "enriched", None, JD + " Location: Noida"), ("unk", "Unknown", "fetched", None, JD),
            ("kept", "2 Locations", "fetched", 1, JD), ("todo", "Unknown", "discovered", None, None)):
        upsert_job(sf, {**_job(fp, loc), "status": status, "jd_tier": tier, "raw_description": text})
    assert retier_open_rows(sf, {"IN"}) == 3
    with sf() as s:
        got = {r.fingerprint: (r.status, r.jd_tier) for r in s.query(SeededJob)}
    assert got == {"in": ("fetched", 1), "us": ("listed", 3), "us-old": ("listed", 3), "asked": ("discovered", 3),
                   "unk-in": ("enriched", 1), "unk": ("listed", 3), "kept": ("fetched", 1), "todo": ("discovered", 2)}


# A region or time zone that includes India keeps the job, with or without "Remote" and next to
# other regions; Southeast/East/Central Asia and non-IST time zones do not.
import pytest as _pytest
from database.geo import india_gate_rule as _rule


@_pytest.mark.parametrize("loc", [
    "APAC", "Asia", "Asia-Pacific", "Asia Pacific", "South Asia", "APJ", "JAPAC", "APAC, EMEA",
    "Europe, LATAM, APAC, the U.S., Canada", "Americas, EMEA, APAC", "Remote (IST ±3h)", "Remote (UTC+5:30)",
    "IST +/- 3 hours", "UTC+3 to UTC+8", "Remote (UTC-1 to UTC+8)", "Global", "Worldwide", "Remote - Asia",
    "Anywhere", "Remote, anywhere", "Remote - anywhere in the world", "Remote (Global)",
])
def test_india_inclusive_region_or_timezone_is_kept(loc):
    assert _rule(loc)[0] == "keep"


@_pytest.mark.parametrize("loc", [
    "Southeast Asia", "East Asia", "Central Asia", "CET (+/- 3 hours)", "Remote - US",
    "Remote (UTC-8 to UTC-5)", "Remote, EMEA", "Singapore", "Tokyo, Japan", "Remote (Europe)",
    # Seen in the board sweep: a weak region word inside a foreign place or name, and Madras, Oregon.
    "All Asia Broadcast Centre", "(Asia) Misawa Air Base-Japan", "Anywhere in France",
    "Anywhere in France, Belgium, Spain", "Global HQ, New York", "Madras, OR",
])
def test_regions_and_timezones_without_india_are_not_kept(loc):
    assert _rule(loc)[0] != "keep"


def test_utc_range_sign_class_is_not_a_character_range():
    """[+-−] used to be the range U+002B..U+2212 (every digit and letter); only + - and the minus sign start an offset."""
    from database import geo
    assert geo._UTC_RANGE.findall("Remote UTC-3 to UTC+8") == [("-3", "+8")]
    assert geo._UTC_RANGE.findall("Remote UTC−3 to UTC+8") == [("−3", "+8")]
    assert geo._UTC_RANGE.findall("Remote UTC 3 to UTC 8") == []
    assert geo._open_to_india("Remote UTC-3 to UTC+8") == "ist_timezone"
