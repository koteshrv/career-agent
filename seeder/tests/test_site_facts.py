import json
from pathlib import Path

import pytest

from extractor import ai_extractor as ax
from extractor import site_facts as sf

FX = json.loads((Path(__file__).parent / "fixtures" / "site_facts_rows.json").read_text(encoding="utf-8"))


def facts(name):
    f = sf.site_facts(FX[name])
    return f, {k: v for k, v in f.items() if k != "site_fields"}


@pytest.mark.parametrize("s,default,want", [
    ("$148K - $190K", "year", (148000, 190000, "USD", "year")),
    ("₹15L - ₹25L", None, (1500000, 2500000, "INR", "year")),
    ("₹8,00,000 - ₹12,00,000", "year", (800000, 1200000, "INR", "year")),
    ("15-25 LPA", None, (1500000, 2500000, "INR", "year")),
    ("INR 6 - 9 Lakhs", None, (600000, 900000, "INR", "year")),
    ("₹1.5M - ₹2.5M INR", "year", (1500000, 2500000, "INR", "year")),
    ("$6K / monthly", "year", (6000, None, "USD", "month")),
    ("₹7K - ₹15K INR / monthly", "year", (7000, 15000, "INR", "month")),
    ("$40 - $60 / hourly", "year", (40, 60, "USD", "hour")),
    ("€60K - €80K EUR", "year", (60000, 80000, "EUR", "year")),
    ("$140K", "year", (140000, None, "USD", "year")),
])
def test_parse_salary(s, default, want):
    r = sf.parse_salary(s, default)
    assert (r["salary_min"], r["salary_max"], r["currency"], r["salary_period"]) == want


@pytest.mark.parametrize("s", ["", "Competitive", "40 - 60", "₹40 - ₹65 INR", "$0", "12 months", "$9K - $5K"])
def test_parse_salary_unknown(s):
    assert sf.parse_salary(s) == {}
    assert sf.parse_salary("$140K", None) == {}  # no stated period and none assumed


@pytest.mark.parametrize("s,want", [
    ("6+ years", (6, None)), ("3-5 Years", (3, 5)), ("2 to 4 yrs", (2, 4)), ("4 years to 6 years", (4, 6)),
    ("Minimum 3 year", (3, None)), ("1+ years", (1, None)), ("Any (new grads ok)", (0, None)),
    ("6-12 months", (0, 1)), ("8-12 years of experience is required", (8, 12)),
    ("5+ years in Java and 2+ years in Kafka", None), ("Fresher and Experienced both can apply", None),
    ("4 - 6", None), ("", None),
])
def test_parse_experience(s, want):
    assert sf.parse_experience(s) == want


def test_parse_experience_bare_range_needs_label():
    assert sf.parse_experience("4 – 6", unit_optional=True) == (4, 6)


def test_small_mappers():
    assert sf.map_employment_type("FULL_TIME") == "full_time"
    assert sf.map_employment_type("CONTRACTOR") == "contract"
    assert sf.map_employment_type("Permanent") == "full_time"
    assert sf.map_employment_type(["FULL_TIME", "PART_TIME"]) is None
    assert sf.map_employment_type("Hiring Now") is None and sf.map_employment_type("UNAVAILABLE") is None
    assert sf.parse_yc_visa("Will sponsor") is True
    assert sf.parse_yc_visa("US citizen/visa only") is False
    assert sf.parse_yc_visa("US citizenship/visa not required") is None
    assert sf.parse_equity("0.10% - 0.50%") is True and sf.parse_equity(None) is None
    assert sf.map_degree("BCom/MCom") == "bachelors" and sf.map_degree("M.Tech or PhD") == "masters"
    assert sf.map_degree("H.S/Graduation") is None and sf.map_degree("UNAVAILABLE") is None
    assert sf.map_remote("Hybrid - Pune") == "hybrid" and sf.map_remote("on-site") == "onsite"


def test_workday_header_label():
    f, d = facts("workday")
    assert d["employment_type"] == "full_time" and d["location_country"] == "IN"
    assert f["site_fields"] == sorted(d)


def test_workday_jsonld_remote():
    assert facts("workday_jsonld")[1]["remote_policy"] == "remote"


def test_header_experience_labels():
    assert facts("ripplehire")[1]["yoe_min"] == 1 and facts("ripplehire")[1]["yoe_max"] == 3
    assert (facts("darwinbox")[1]["yoe_min"], facts("darwinbox")[1]["yoe_max"]) == (4, 6)
    d = facts("accenture")[1]
    assert (d["yoe_min"], d["yoe_max"], d["degree_required"]) == (1, 3, "bachelors")
    d = facts("tcs")[1]
    assert d["yoe_min"] == 3 and d["required_skills"] == ["Project Management"]
    assert facts("workable")[1]["yoe_max"] is None  # "6+ years": open-ended, owned by the site


def test_jsonld_salary_and_placeholders():
    d = facts("getro_salary")[1]
    assert (d["salary_min"], d["salary_max"], d["currency"], d["salary_period"]) == (112840, 143750, "USD", "year")
    assert "salary_min" not in facts("jibe_placeholder")[1]  # baseSalary 0 USD, skills/education UNAVAILABLE
    assert "degree_required" not in facts("jibe_placeholder")[1]


def test_jsonld_months_of_experience_and_telecommute():
    js = {"@type": "JobPosting", "employmentType": ["FULL_TIME"], "jobLocationType": "TELECOMMUTE",
          "experienceRequirements": {"@type": "OccupationalExperienceRequirements", "monthsOfExperience": 40},
          "educationRequirements": {"credentialCategory": "master degree"}, "skills": "Python, Go"}
    d = sf.site_facts({"payload": json.dumps(js)})
    assert (d["yoe_min"], d["yoe_max"], d["employment_type"], d["remote_policy"], d["degree_required"]) == (3, None, "full_time", "remote", "masters")
    html = '<html><script type="application/ld+json">%s</script></html>' % json.dumps(js)
    assert sf.site_facts({"payload": html})["yoe_min"] == 3


def test_location_remote_and_cities():
    d = facts("ibm_hybrid")[1]
    assert d["remote_policy"] == "hybrid" and d["cities"] == ["Bengaluru"] and d["location_country"] == "IN"
    assert facts("darwinbox")[1]["cities"][:2] == ["Agra", "Allahabad"]


def test_nothing_stated_is_omitted():
    d = facts("peoplestrong_nothing")[1]
    assert set(d) <= {"cities", "location_country"}
    assert sf.site_facts({"title": "x"}) == {} and sf.site_facts(None) == {}
    d = facts("smartrecruiters_hs")[1]
    assert "degree_required" not in d


def test_yc_usd():
    f, d = facts("yc_usd")
    assert (d["salary_min"], d["salary_max"], d["currency"], d["salary_period"]) == (150000, 200000, "USD", "year")
    assert d["visa_sponsorship"] is True and d["has_equity"] is True and d["yoe_min"] == 6
    assert "JavaScript" in d["tech_stack"]


def test_yc_inr_monthly_and_visa_false():
    d = facts("yc_inr_monthly")[1]
    assert (d["salary_min"], d["salary_max"], d["currency"], d["salary_period"]) == (7000, 15000, "INR", "month")
    assert d["visa_sponsorship"] is False and d["employment_type"] == "internship"


def test_yc_minimal_has_no_guesses():
    d = facts("yc_minimal")[1]
    assert "salary_min" not in d and "visa_sponsorship" not in d and "has_equity" not in d
    assert d["yoe_min"] == 0


def test_known_line_and_prompt():
    f = sf.site_facts(FX["yc_usd"])
    line = sf.known_line(f)
    assert "salary_min=150000" in line and "visa_sponsorship=true" in line and "yoe_max=null" in line
    job = {"company": "A", "title": "Dev", "raw_description": "Build things in Python. " * 20, "site_facts": f}
    plain = {k: v for k, v in job.items() if k != "site_facts"}
    with_facts = ax.build_batch_extraction_prompt([job])
    assert f"Site facts: {line}\nDescription:" in with_facts and "Site facts\" line" in with_facts
    base = ax.build_batch_extraction_prompt([plain])
    assert "Site facts" not in base  # no facts: the prompt is unchanged
    # the item still goes to the model with its text
    assert "Build things in Python" in with_facts


def test_merge_precedence():
    f = sf.site_facts(FX["yc_usd"])
    raw = {"core_title": "Backend Engineer", "yoe_min": 2, "yoe_max": 4, "salary_min": 1, "currency": "INR",
           "visa_sponsorship": False, "tech_stack": ["Python", "git"], "employment_type": "contract"}
    m = ax.normalize_metadata(raw, model="m", site=f)
    assert (m["yoe_min"], m["yoe_max"]) == (6, None)  # site wins, incl. its open-ended max
    assert (m["salary_min"], m["salary_max"], m["currency"], m["salary_period"]) == (150000, 200000, "USD", "year")
    assert m["visa_sponsorship"] is True and m["employment_type"] == "full_time"
    assert m["core_title"] == "Backend Engineer"  # description-only keys stay the model's
    assert m["tech_stack"][:4] == f["tech_stack"] and "Python" in m["tech_stack"] and m["tech_stack"].count("Git") == 1
    assert m["site_fields"] == f["site_fields"]


def test_merge_without_facts_and_failed_answer():
    assert "site_fields" not in ax.normalize_metadata({"core_title": "x"}, model="m")
    assert ax.normalize_metadata({}, model="m", site={"site_fields": ["yoe_min"], "yoe_min": 3}) == {}
    assert ax.normalize_metadata({"batch_id": 0}, site={"site_fields": ["yoe_min"], "yoe_min": 3}) == {}


def test_list_record_salary_is_yearly_and_blank_currency_is_unknown():
    d = sf.site_facts({"listing": {"salary": {"min": 175000, "max": 205000, "currency": "USD"}}})
    assert (d["salary_min"], d["salary_max"], d["currency"], d["salary_period"]) == (175000, 205000, "USD", "year")
    assert "salary_min" not in sf.site_facts({"listing": {"salary": {"min": 1, "max": 2, "currency": ""}}})
