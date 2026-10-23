"""Pure tests for database/job_flags.py (no DB)."""
import importlib.util
from datetime import date
from pathlib import Path

_p = Path(__file__).resolve().parent.parent / "database" / "job_flags.py"
_s = importlib.util.spec_from_file_location("job_flags", _p)
jf = importlib.util.module_from_spec(_s)
_s.loader.exec_module(jf)

NOW = date(2026, 10, 24)


def flags(**kw):
    row = {"company": "Acme", "title": "Backend Engineer", "url": "", "provider": "", "text": "Build APIs."}
    row.update(kw)
    return jf.job_flags(row, now=NOW)


def test_clean_row_is_not_hidden():
    o = flags()
    assert not o["hidden"] and o["reasons"] == {}


def test_weblee_staffing():
    o = flags(company="Weblee Technologies", provider="smartrecruiters",
              text="Welcome To Weblee Technologies!!! We are Hiring for Official Vacancies for our reputed client")
    assert o["staffing"] and o["reasons"]["staffing"]


def test_our_client_text_flags_but_it_services_employer_does_not():
    t = "We are hiring on behalf of our client, a leading bank."
    assert flags(company="Talent Bridge", text=t)["staffing"]
    assert not flags(company="Infosys Limited", text=t)["staffing"]
    assert not flags(text="We help our clients succeed.")["staffing"]


def test_scam_needs_strong_signal():
    assert flags(text="Pay registration fee of Rs 500 to confirm your seat")["scam_risk"]
    assert flags(text="Work from home data entry, earn Rs 5000 per day, no interview")["scam_risk"]
    assert not flags(text="Send resume to hr@gmail.com")["scam_risk"]


def test_test_or_junk():
    assert flags(title="test requisition1")["test_or_junk"]
    assert flags(title="Custom Fields")["test_or_junk"]
    assert flags(text="Lorem ipsum dolor sit amet")["test_or_junk"]
    assert not flags(title="Test Automation Engineer")["test_or_junk"]
    assert not flags(title="QA Test Lead")["test_or_junk"]


def test_evergreen():
    assert flags(title="General Application")["evergreen_risk"]
    assert flags(title="Talent Pool - Engineering")["evergreen_risk"]
    assert flags(dup_count=25)["evergreen_risk"]
    assert flags(dup_count=3, dup_span_days=200)["evergreen_risk"]
    assert not flags(dup_count=9)["evergreen_risk"]
    assert flags(date_posted="2025-01-01")["evergreen_risk"]
    assert not flags(date_posted="2026-10-01")["evergreen_risk"]


def test_apply_process():
    assert flags(provider="greenhouse")["apply_process"] == "simple"
    assert flags(provider="workday")["apply_process"] == "account_required"
    assert flags(provider="phenom", url="https://x.wd5.myworkdayjobs.com/a")["apply_process"] == "account_required"
    assert flags(provider="getro", url="https://boards.greenhouse.io/x/jobs/1")["apply_process"] == "simple"
    assert flags(provider="nope")["apply_process"] == "unknown"


def test_deterministic():
    assert flags(title="General Application") == flags(title="General Application")
