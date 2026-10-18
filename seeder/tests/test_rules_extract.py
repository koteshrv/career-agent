"""
Deterministic attribute extraction (extractor/rules_extract.py) and how it reaches
the central store: structured_metadata.rules on every pushed row, promotion into
empty AI fields, and PUSH_UNENRICHED.
"""
import os
import sys
import tempfile
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from database.db import SeededJob, get_unpushed_jobs, init_db, mark_pushed, upsert_job
from extractor.rules_extract import extract, promote


def _yoe(text):
    r = extract("Engineer", text)
    return r.get("yoe_min"), r.get("yoe_max")


def test_years_of_experience_forms():
    assert _yoe("We need 3-5 years of experience in Java.") == (3, 5)
    assert _yoe("3 to 5 yrs experience in backend") == (3, 5)
    assert _yoe("Experience: 8 – 10 Years") == (8, 10)
    assert _yoe("5+ yrs in SAP ABAP") == (5, None)
    assert _yoe("Minimum 7.5 years of experience is required") == (7.5, None)
    assert _yoe("Minimum 12 year(s) of experience is required") == (12, None)
    assert _yoe("at least 2 years working with Kafka") == (2, None)
    assert _yoe("2+ years of experience in sales") == (2, None)
    assert _yoe("You have five years of experience in recruiting") == (5, None)
    assert _yoe("5 ans d'expérience minimum en développement") == (5, None)


def test_years_that_are_not_experience():
    assert _yoe("Founded 20 years ago, we build payments.") == (None, None)
    assert _yoe("With over 25 years of excellence, Acme leads the market.") == (None, None)
    assert _yoe("Promotion within 2 years. 3 year warranty on all parts.") == (None, None)
    assert _yoe("You must be at least 18 years of age.") == (None, None)
    assert _yoe("Educational Qualification: 15 years full time education") == (None, None)
    assert _yoe("We have been growing over the past 10 years.") == (None, None)
    assert _yoe("Build dashboards. " * 20 + "Similar jobs\nData Analyst | Experience: 15-20 years") == (None, None)


def test_overall_requirement_beats_sub_requirements():
    # the smaller figures qualify the main one; "preferred" is not required
    assert _yoe("9 to 14 years of experience with 3 to 5 years in SAP BTP") == (9, 14)
    assert _yoe("8+ years of software engineering experience, ideally with 2+ years at Staff level") == (8, None)
    assert _yoe("Minimum qualifications: 3 years of experience in Python. "
                "Preferred qualifications: 6 years of experience in ML.") == (3, None)


def _pay(text):
    r = extract("Engineer", text)
    return tuple(r.get(k) for k in ("salary_min", "salary_max", "currency", "salary_period"))


def test_salary_forms():
    assert _pay("CTC: 12-18 LPA") == (1200000, 1800000, "INR", "year")
    assert _pay("Salary: Rs 10 - 15 lakhs per annum") == (1000000, 1500000, "INR", "year")
    assert _pay("Compensation: ₹8,00,000 per annum") == (800000, None, "INR", "year")
    assert _pay("Stipend: ₹50,000 per month") == (600000, None, "INR", "month")
    assert _pay("Base salary $120k - $150k") == (120000, 150000, "USD", "year")
    assert _pay("The base pay range is $120,000–$140,000 annually.") == (120000, 140000, "USD", "year")
    assert _pay("Pay: $45 - $60 per hour") == (45, 60, "USD", "hour")
    assert _pay("Individual pay is set by location. Canada: $224000 - $229000 (CAD) + bonus") == (224000, 229000, "CAD", "year")
    assert _pay("Salary range: €60.000 - €75.000 per year") == (60000, 75000, "EUR", "year")


def test_no_salary_without_an_explicit_figure():
    assert _pay("We offer a competitive salary and great benefits.") == (None,) * 4
    assert _pay("We raised $120M in funding and serve 5,000 customers.") == (None,) * 4
    assert _pay("Our $5 billion company pays well.") == (None,) * 4
    assert _pay("Salary: $5 - $9,000,000") == (None,) * 4  # max > 5x min: not a real range


def test_skills_dictionary():
    r = extract("Backend Engineer", "Must know C++, C#, .NET, Node.js, CI/CD and PostgreSQL (postgres). "
                                    "Stakeholder Management is key.")
    assert r["skills"] == ["C++", "C#", ".NET", "Node.js", "CI/CD", "PostgreSQL", "Stakeholder Management"]


def test_go_and_r_need_a_skills_context():
    # exact-case aliases still match a sentence-initial "React ..." / "Excel ..." (known limit)
    english = extract("Engineer", "You will go to client sites, react to incidents and excel at teamwork "
                                  "in our R&D centre. Go-live is in May.").get("skills", [])
    assert not {"Go", "R", "C", "React", "Microsoft Excel"} & set(english)
    listed = extract("Engineer", "Languages: Python, Go, R, C and Rust. We also use Golang and React.")["skills"]
    assert {"Go", "R", "C", "Rust", "React", "Python"} <= set(listed)


def test_skills_are_capped_at_50():
    from extractor.rules_extract import _skill_tables
    names = list(dict.fromkeys(_skill_tables()[3].values()))[:80]
    assert len(extract("x", ", ".join(names))["skills"]) == 50


def test_workplace_cues():
    assert extract("Engineer", "This is a fully remote role.")["workplace"] == "remote"
    assert extract("Engineer", "Work from home allowed (WFH).")["workplace"] == "remote"
    assert extract("Engineer", "Hybrid working: 3 days in office. Remote-first culture.")["workplace"] == "hybrid"
    assert extract("Engineer", "This role is hybrid (4 days a week in our Mountain View office)")["workplace"] == "hybrid"
    assert extract("Engineer", "Work from office, 5 days a week.")["workplace"] == "onsite"
    assert extract("Engineer (Remote)", "Build things.")["workplace"] == "remote"
    assert extract("Engineer", "Build things.", "Bangalore, IN · Hybrid")["workplace"] == "hybrid"
    assert "workplace" not in extract("Engineer", "Experience with hybrid cloud and remote monitoring.")


def test_visa_sponsorship():
    assert extract("x", "Visa sponsorship is available for this role.")["visa_sponsorship"] is True
    assert extract("x", "We are unable to sponsor visas.")["visa_sponsorship"] is False
    assert extract("x", "You must be authorized to work without sponsorship.")["visa_sponsorship"] is False
    assert extract("x", "Applicants who do not require Google's sponsorship of a visa.")["visa_sponsorship"] is False
    assert "visa_sponsorship" not in extract("x", "We value diversity.")


def test_education_lowest_accepted_level():
    assert extract("x", "Bachelor's or Master's degree in CS")["education"] == "bachelors"
    assert extract("x", "B.Tech/B.E. in Computer Science")["education"] == "bachelors"
    assert extract("x", "MBA from a premier institute")["education"] == "masters"
    assert extract("x", "PhD in Machine Learning required")["education"] == "phd"
    assert extract("x", "Diploma or B.E. in Mechanical")["education"] == "associates"
    assert extract("x", "No degree required.")["education"] == "none"
    assert "education" not in extract("x", "Proficiency in MS Office and MS Excel.")


def test_employment_type():
    assert extract("Software Engineering Intern", "Build stuff")["employment_type"] == "internship"
    assert extract("Recruiter (Fixed Term Contract)", "x")["employment_type"] == "contract"
    assert extract("Full Stack Developer", "Contract Type: Permanent")["employment_type"] == "full_time"
    assert extract("Engineer", "This is a part-time position.")["employment_type"] == "part_time"
    assert extract("Engineer", "x", listing={"employmentType": "CONTRACTOR"})["employment_type"] == "contract"
    assert "employment_type" not in extract("Full Stack Developer", "Build stuff")


def test_seniority_from_title_then_years():
    cases = {
        "Software Engineering Intern": "intern", "Graduate Engineer Trainee": "intern",
        "Junior Developer": "junior", "Associate Consultant": "junior", "Software Engineer I": "junior",
        "Software Engineer II": "mid", "Sr. Data Scientist": "senior", "Tech Lead": "senior",
        "Software Engineer III": "senior", "Staff Software Engineer": "staff", "Principal Architect": "principal",
        "Director of Engineering": "executive", "VP, Sales": "executive", "Head of Marketing": "executive",
        "CTO": "executive", "CIO Advisory Senior Consultant": "senior",
    }
    for title, level in cases.items():
        assert extract(title, "")["seniority"] == level, title
    assert extract("Data Analyst", "1+ years of experience")["seniority"] == "junior"
    assert extract("Data Analyst", "3+ years of experience")["seniority"] == "mid"
    assert extract("Data Analyst", "6+ years of experience")["seniority"] == "senior"
    assert "seniority" not in extract("Data Analyst", "Analyse data.")


def test_output_shape():
    r = extract("Senior Engineer", "5-7.5 years of experience in Python. Salary 20-30 LPA. Hybrid role.")
    assert r == {"v": 1, "yoe_min": 5, "yoe_max": 7.5, "seniority": "senior", "skills": ["Python"],
                 "salary_min": 2000000, "salary_max": 3000000, "currency": "INR", "salary_period": "year",
                 "workplace": "hybrid"}
    assert extract("", "") == {"v": 1}


def test_promote_fills_only_empty_ai_fields():
    rules = {"v": 1, "yoe_min": 7.5, "yoe_max": 9.5, "skills": ["Python", "Stakeholder Management"]}
    empty = promote({}, dict(rules))
    assert empty["rules"] == rules
    assert (empty["yoe_min"], empty["yoe_max"]) == (7, 10)
    assert empty["tech_stack"] == ["Python"] and empty["required_skills"] == ["Stakeholder Management"]

    ai = {"yoe_min": 3, "yoe_max": None, "tech_stack": ["Java"], "required_skills": []}
    promote(ai, dict(rules))
    assert ai["yoe_min"] == 3 and ai["yoe_max"] is None and ai["tech_stack"] == ["Java"] and ai["required_skills"] == []

    only_max = promote({"yoe_max": 4, "required_skills": ["Sales"]}, dict(rules))
    assert "yoe_min" not in only_max and "tech_stack" not in only_max

    tech_only = promote({}, {"v": 1, "skills": ["Python"]})
    assert tech_only["tech_stack"] == ["Python"] and "required_skills" not in tech_only and "yoe_min" not in tech_only


# ---------------------------------------------------------------- push path

JD = "We need 3-5 years of experience with Python and Kafka. Fully remote role. " * 3


def _db():
    return init_db(os.path.join(tempfile.mkdtemp(), "t.db"))


def _add(sf, fp, status, meta=None):
    upsert_job(sf, {"fingerprint": fp, "company": "Acme", "title": "Backend Engineer", "url": f"https://acme.example/{fp}",
                    "location": "Pune, India", "raw_description": JD, "structured_metadata": meta, "status": status})


def test_row_for_sync_carries_rules_and_promotes():
    sf = _db()
    _add(sf, "ai", "enriched", {"seniority": "mid", "yoe_min": 4, "tech_stack": ["Go"]})
    _add(sf, "bare", "enriched", None)
    rows = {r["fingerprint"]: r["structured_metadata"] for r in get_unpushed_jobs(sf)}
    ai, bare = rows["ai"], rows["bare"]
    assert ai["rules"]["yoe_min"] == 3 and ai["rules"]["skills"] == ["Python", "Apache Kafka"]
    assert ai["yoe_min"] == 4 and ai["tech_stack"] == ["Go"] and ai["rules"]["workplace"] == "remote"
    # no AI metadata: rules and the promoted fields, but no invented remote_policy
    assert bare["rules"]["workplace"] == "remote" and "remote_policy" not in bare
    assert (bare["yoe_min"], bare["yoe_max"]) == (3, 5) and bare["tech_stack"] == ["Python", "Apache Kafka"]


def test_push_unenriched_flag(monkeypatch):
    sf = _db()
    _add(sf, "e", "enriched", {"seniority": "mid"})
    _add(sf, "f", "fetched")
    monkeypatch.delenv("PUSH_UNENRICHED", raising=False)
    assert [r["fingerprint"] for r in get_unpushed_jobs(sf)] == ["e"]
    monkeypatch.setenv("PUSH_UNENRICHED", "true")
    rows = {r["fingerprint"]: r for r in get_unpushed_jobs(sf)}
    assert set(rows) == {"e", "f"} and rows["f"]["structured_metadata"]["rules"]["yoe_min"] == 3
    monkeypatch.setenv("PUSH_UNENRICHED", "0")
    assert [r["fingerprint"] for r in get_unpushed_jobs(sf)] == ["e"]


def test_enriching_a_pushed_fetched_row_queues_it_again(monkeypatch):
    sf = _db()
    monkeypatch.setenv("PUSH_UNENRICHED", "1")
    _add(sf, "f", "fetched")
    _add(sf, "e", "enriched", {"seniority": "mid"})
    mark_pushed(sf, ["f", "e"])
    assert get_unpushed_jobs(sf) == []
    _add(sf, "f", "enriched", {"seniority": "senior"})   # the AI caught up: push its metadata
    _add(sf, "e", "enriched", {"seniority": "senior"})   # re-enriching an enriched row changes nothing here
    rows = get_unpushed_jobs(sf)
    assert [r["fingerprint"] for r in rows] == ["f"] and rows[0]["structured_metadata"]["seniority"] == "senior"


def test_unenriched_row_drops_a_failing_jd(monkeypatch):
    sf = _db()
    monkeypatch.setenv("PUSH_UNENRICHED", "1")
    good = ("About the role: You will design and build backend services in Python and Kafka for our payments platform. "
            "Responsibilities: own APIs end to end, review code, mentor engineers and work with product. "
            "Requirements: 3-5 years of experience with Python, SQL and distributed systems; strong communication skills. "
            "Benefits: health insurance, flexible hours and learning budget. ") * 2
    upsert_job(sf, {"fingerprint": "good", "company": "Acme", "title": "Backend Engineer", "url": "https://acme.example/good",
                    "location": "Pune, India", "raw_description": good, "status": "fetched"})
    upsert_job(sf, {"fingerprint": "junk", "company": "Acme", "title": "Backend Engineer", "url": "https://acme.example/junk",
                    "location": "Pune, India", "raw_description": "Home | Careers | Login", "status": "fetched"})
    rows = {r["fingerprint"]: r for r in get_unpushed_jobs(sf)}
    assert rows["good"]["raw_description"] == good
    assert rows["junk"]["raw_description"] is None and rows["junk"]["title"] == "Backend Engineer"


def test_unreadable_numbers_are_skipped_not_fatal():
    from extractor.rules_extract import extract
    out = extract("Engineer", "Salary: EUR 102.675.00 per year. Requires 1.2.3 years of experience.", "Berlin")
    assert "salary_min" not in out and "yoe_min" not in out
