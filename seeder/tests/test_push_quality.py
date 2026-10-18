"""
What the central store receives (database.db._row_for_sync, shared by the API and
Postgres writers): normalised location, country, workplace and currency, the
not-a-job filter, the India-first enrichment queue, and the enricher prompt rules.
"""
import os
import sys
import tempfile
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import runner
from database import pg
from database.db import (
    SeededJob, fix_currency, flag_not_a_job, get_unpushed_jobs, get_unsynced_closures, init_db,
    is_not_a_job, iter_jobs_for_enrichment, mark_pushed, record_company_sightings, resolve_workplace, upsert_job,
)
from database.geo import infer_country, normalize_location, remote_region
from extractor import ai_extractor as ax

JD = "Build backend services in Python. " * 10


def _db():
    return init_db(os.path.join(tempfile.mkdtemp(), "t.db"))


def _add(sf, fp, location="Pune, India", title=None, raw=JD, meta=None, status="enriched", company="Acme"):
    upsert_job(sf, {"fingerprint": fp, "company": company, "title": title or f"Engineer {fp}",
                    "url": f"https://acme.example/{fp}", "location": location, "raw_description": raw,
                    "structured_metadata": meta if meta is not None else {"seniority": "mid"}, "status": status})


def _pushed(sf, fp):
    return next(r for r in get_unpushed_jobs(sf) if r["fingerprint"] == fp)


# ---------------------------------------------------------------- 3. location

def test_normalize_location():
    cases = {
        "BANGALORE, Karnataka, India": ("Bengaluru, Karnataka, India", "IN", None),
        "  Bangalore, IN · Hybrid ": ("Bengaluru, India", "IN", "hybrid"),
        "PUNE, IN · Hybrid": ("Pune, India", "IN", "hybrid"),
        "Bengaluru, IND-29, IND, 560035": ("Bengaluru, India", "IN", None),
        "Bengaluru, Karnataka, IND": ("Bengaluru, Karnataka, India", "IN", None),
        "Gurgaon, India, 122002": ("Gurugram, India", "IN", None),
        "Bombay": ("Mumbai", "IN", None),
        "Chennai (ex Madras), India": ("Chennai, India", "IN", None),
        "Madras": ("Chennai", "IN", None),
        "3 Locations": ("Multiple locations", None, None),
        "Multiple Cities · Hybrid": ("Multiple locations", None, "hybrid"),
        "United States, Multiple Locations, Multiple Locations": ("United States, Multiple locations", "US", None),
        "Remote, , India, Remote": ("Remote, India", "IN", "remote"),
        "Unknown": (None, None, None),
        None: (None, None, None),
        # Indiana is never India
        "Fishers, IN": ("Fishers, IN", None, None),
        "Indianapolis, IN": ("Indianapolis, IN", "US", None),
        "Carmel, Indiana, IN": ("Carmel, Indiana, IN", "US", None),
    }
    for raw, want in cases.items():
        assert normalize_location(raw) == want, raw


def test_infer_country_no_longer_defaults():
    assert infer_country(None) == (None, None, None)  # no location is not "remote"
    assert infer_country("Fishers, IN")[0] is None
    assert infer_country("Pune, IN")[0] == "IN"


def test_push_sends_normalised_location_and_keeps_the_original():
    sf = _db()
    _add(sf, "a", location="BANGALORE, Karnataka, IND")
    row = _pushed(sf, "a")
    assert row["location"] == "Bengaluru, Karnataka, India" and row["country_code"] == "IN"
    assert row["location_raw"] == "BANGALORE, Karnataka, IND"
    assert row["structured_metadata"]["location_raw"] == "BANGALORE, Karnataka, IND"
    with sf() as s:  # SQLite keeps the board's own string
        assert s.query(SeededJob).filter_by(fingerprint="a").one().location == "BANGALORE, Karnataka, IND"
    p = pg.to_params(row)
    assert p["location"] == "Bengaluru, Karnataka, India" and p["country_code"] == "IN"


# ---------------------------------------------------------------- 4. hybrid

def test_resolve_workplace():
    assert resolve_workplace("hybrid", "Work from office five days.", "onsite") == "hybrid"  # listing wins
    assert resolve_workplace(None, "This is a hybrid role based in Pune.", "onsite") == "hybrid"
    assert resolve_workplace(None, "You will work 3 days a week in the office.", None) == "hybrid"
    assert resolve_workplace(None, "Work from office 3 days a week.", None) == "hybrid"
    assert resolve_workplace(None, "Experience with hybrid cloud and hybrid apps.", "onsite") == "onsite"
    assert resolve_workplace(None, "5 days in office.", None) == "onsite"
    assert resolve_workplace(None, "Hybrid working available.", "remote") == "remote"  # explicit AI remote stays
    assert resolve_workplace(None, "", None, "remote") == "remote"
    assert resolve_workplace(None, "", "unknown") == "onsite"


def test_ibm_hybrid_location_pushes_hybrid_and_fixes_remote_policy():
    sf = _db()
    _add(sf, "ibm", location="Bangalore, IN · Hybrid", meta={"remote_policy": "onsite", "seniority": "mid"})
    row = _pushed(sf, "ibm")
    assert row["workplace"] == "hybrid" and row["structured_metadata"]["remote_policy"] == "hybrid"
    assert pg.to_params(row)["workplace_type"] == "hybrid"


# ---------------------------------------------------------------- 5. not a job

def test_not_a_job_titles():
    for t in ("Talent Community", "Join our Talent Network", "Spontaneous Application - Spain",
              "General Application", "Sales Development Representative - Future Opportunities",
              "Join Corti's Talent Community", "Initiativbewerbung (w/m/d)", "Open Application (Denmark)"):
        assert is_not_a_job(t), t
    for t in ("Software Engineer", "Community Manager", "Applications Engineer", "Talent Acquisition Partner"):
        assert not is_not_a_job(t), t


def test_flag_not_a_job_closes_rows_and_expires_pushed_copies():
    sf = _db()
    _add(sf, "real")
    _add(sf, "pool", title="Join our Talent Community")
    mark_pushed(sf, ["pool"])
    assert flag_not_a_job(sf) == 1
    assert [r["fingerprint"] for r in get_unpushed_jobs(sf)] == ["real"]
    assert get_unsynced_closures(sf) == ["pool"]  # the Postgres path expires it
    with sf() as s:
        assert s.query(SeededJob).filter_by(fingerprint="pool").one().status == "not_a_job"
    mark_pushed(sf, ["pool"])
    assert record_company_sightings(sf, "Acme", {"real", "pool"})["reopened"] == 0  # stays closed while listed
    assert flag_not_a_job(sf) == 0


# ---------------------------------------------------------------- 6. other regions

def test_remote_region():
    assert remote_region("Remote (North America)", "") == "AMER"
    assert remote_region("Remote, EMEA/LATAM", "") == "EMEA"
    assert remote_region("Europe", "") == "EU"
    assert remote_region("Remote", "You must be based in the US to apply.") == "US"
    assert remote_region("Remote", "Remote - Canada only.") == "CA"
    assert remote_region(None, "Candidate must be legally authorized to work in the United States") == "US"
    assert remote_region("Remote", "You will support our EMEA clients.") is None
    assert remote_region("Remote, Global", "") is None


def test_push_country_for_region_restricted_remote_jobs():
    sf = _db()
    _add(sf, "us", location="Remote", raw=JD + " This role is US only.")
    _add(sf, "eu", location="Remote (Europe)")
    _add(sf, "none", location=None)
    _add(sf, "pune", location="Pune, India", raw=JD + " Must be based in the US.")  # a named city wins
    us, eu, none, pune = (_pushed(sf, f) for f in ("us", "eu", "none", "pune"))
    assert us["country_code"] == "US" and us["workplace"] == "remote"
    assert eu["country_code"] is None and eu["structured_metadata"]["remote_region"] == "EU"
    assert none["country_code"] is None and none["workplace"] == "onsite"  # never IN, never remote by default
    assert pune["country_code"] == "IN"


# ---------------------------------------------------------------- 7. currency + prompt

def test_fix_currency():
    m = {"currency": "USD"}
    assert fix_currency(m, "IN", "CTC 12 LPA") and m["currency"] == "INR"
    m = {"currency": "EUR"}
    assert fix_currency(m, "IN", "No pay mentioned.") and m["currency"] == "INR"
    m = {"currency": "USD"}
    assert not fix_currency(m, "IN", "Pays $120,000 for this US-payroll role") and m["currency"] == "USD"
    m = {"currency": "USD"}
    assert not fix_currency(m, "US", "No pay mentioned.") and m["currency"] == "USD"
    m = {}
    assert not fix_currency(m, "IN", "") and "currency" not in m


def test_push_fixes_currency_on_indian_jobs():
    sf = _db()
    _add(sf, "a", location="Hyderabad, India", meta={"currency": "USD", "salary_min": 1200000})
    assert _pushed(sf, "a")["structured_metadata"]["currency"] == "INR"


def test_prompts_forbid_invented_pay_benefits_and_years():
    for prompt in (ax.build_batch_extraction_prompt([{"company": "Acme", "title": "Eng", "raw_description": JD}]),
                   ax.build_extraction_prompt("Acme", "Eng", JD)):
        assert "Never invent compensation or benefits" in prompt
        assert '"Competitive salary", "Standard benefits"' in prompt
        assert "Never widen, round into or invent a range" in prompt and '"7.5 years" is yoe_min 7' in prompt
        assert '"INR"' in prompt
        assert "Unlimited PTO" not in prompt and "401k" not in prompt  # the examples no longer model invented perks
    assert "omit unknown sections entirely" in ax.build_extraction_prompt("Acme", "Eng", JD)


# ---------------------------------------------------------------- 8. employer's text

def test_both_writers_send_the_employer_jd_and_the_summary():
    sf = _db()
    upsert_job(sf, {"fingerprint": "a", "company": "Acme", "title": "Eng", "url": "https://acme.example/a",
                    "location": "Pune, India", "raw_description": JD, "cleaned_description": "AI summary",
                    "structured_metadata": {"seniority": "mid"}, "status": "enriched"})
    row = _pushed(sf, "a")
    p = pg.to_params(row)
    assert p["raw_description"] == JD and p["cleaned_description"] == "AI summary"
    sent = []
    original = runner.push_jobs_to_central_api
    try:
        runner.push_jobs_to_central_api = lambda jobs, api_url: sent.extend(jobs) or True
        assert runner._push_via_api([row], "http://api.test")
    finally:
        runner.push_jobs_to_central_api = original
    rec = sent[0]
    assert rec["raw_description"] == JD and rec["description_raw"] == JD and rec["cleaned_description"] == "AI summary"
    assert rec["location"] == "Pune, India" and rec["country_code"] == "IN" and rec["country"] == "India"


# ---------------------------------------------------------------- 1. Accenture

def test_enrichment_queue_is_india_first_then_newest():
    sf = _db()
    for fp, loc in (("old_in", "India"), ("us", "Austin, TX"), ("new_in", "Bengaluru, India"), ("none", None)):
        _add(sf, fp, location=loc, status="fetched", meta={})
    order = [r["fingerprint"] for chunk in iter_jobs_for_enrichment(sf, chunk=1) for r in chunk]
    assert order == ["new_in", "old_in", "none", "us"]


def test_sightings_refresh_a_changed_listing_location():
    sf = _db()
    _add(sf, "acn", location="India")
    _add(sf, "cog", location="Unknown")
    _add(sf, "same", location="Pune, India")
    mark_pushed(sf, ["acn", "cog", "same"])
    record_company_sightings(sf, "Acme", {"acn": "Bengaluru, India", "cog": "Chennai, Tamil Nadu, India · Hybrid",
                                          "same": "Pune, India"})
    rows = {r["fingerprint"]: r for r in get_unpushed_jobs(sf)}
    assert set(rows) == {"acn", "cog"}  # re-pushed with the new location; the unchanged one is not
    assert rows["acn"]["location"] == "Bengaluru, India"
    assert rows["cog"]["location"] == "Chennai, Tamil Nadu, India" and rows["cog"]["country_code"] == "IN"
    assert rows["cog"]["workplace"] == "hybrid"
    record_company_sightings(sf, "Acme", {"acn": "Unknown", "cog": None})  # a blank listing never erases one
    with sf() as s:
        assert s.query(SeededJob).filter_by(fingerprint="acn").one().location == "Bengaluru, India"


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
