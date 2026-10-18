import pytest
from backend.services.jd_fetcher import (
    canonicalize_url,
    normalize_title,
    compute_job_fingerprint,
    classify_liveness,
    extract_text_from_html
)

def test_canonicalize_url():
    raw_1 = "https://boards.greenhouse.io/stripe/jobs/12345?gh_src=linkedin&utm_source=feed#app"
    raw_2 = "https://boards.greenhouse.io/stripe/jobs/12345/"
    c1 = canonicalize_url(raw_1)
    c2 = canonicalize_url(raw_2)
    assert c1 == "https://boards.greenhouse.io/stripe/jobs/12345"
    assert c2 == "https://boards.greenhouse.io/stripe/jobs/12345"
    assert c1 == c2

def test_normalize_title():
    t1 = "Senior Backend Engineer - (Req #1092) [Remote]"
    t2 = "senior   backend   engineer"
    assert normalize_title(t1) == "senior backend engineer"
    assert normalize_title(t2) == "senior backend engineer"

def test_compute_job_fingerprint():
    fp1 = compute_job_fingerprint("https://boards.greenhouse.io/datadog/jobs/999?utm_medium=job_board")
    fp2 = compute_job_fingerprint("https://boards.greenhouse.io/datadog/jobs/999")
    assert len(fp1) == 64
    assert fp1 == fp2


def test_fingerprint_matches_shared_vectors():
    """Same file as career-agent-api and career-agent-seeder: all three must agree."""
    import json
    from pathlib import Path
    doc = json.loads((Path(__file__).parent / "fingerprint-vectors.json").read_text())
    assert len(doc["vectors"]) >= 20
    for v in doc["vectors"]:
        assert canonicalize_url(v["input"]) == v["canonical"], v["input"]
        assert compute_job_fingerprint(v["input"]) == v["fingerprint"], v["input"]


def test_classify_liveness():
    assert classify_liveness("Error 404: Page not found") == "expired"
    assert classify_liveness("Thank you for your interest. This position has been filled.") == "expired"
    assert classify_liveness("Short") == "expired"
    sample_active = (
        "We are looking for a Senior Backend Engineer to join our team. "
        "You will design high-throughput APIs, build distributed systems with Python and Go, "
        "and maintain our core infrastructure. Competitive salary and remote flexibility provided."
    )
    assert classify_liveness(sample_active) == "active"

def test_extract_text_from_html_json_ld():
    html_with_json_ld = """
    <html>
      <head>
        <script type="application/ld+json">
        {
          "@context": "https://schema.org/",
          "@type": "JobPosting",
          "title": "Data Engineer",
          "description": "<p>Build data pipelines using Spark and Kafka in a cloud environment.</p>"
        }
        </script>
      </head>
      <body><h1>Ignored Header</h1></body>
    </html>
    """
    extracted = extract_text_from_html(html_with_json_ld)
    assert "Build data pipelines using Spark and Kafka" in extracted
    assert "Ignored Header" not in extracted


# --- clean_jd_text: page chrome and Word-markup leftovers (same as the seeder's tests/test_fetcher.py) ---
import json  # noqa: E402
from pathlib import Path  # noqa: E402

import backend.services.jd_fetcher as jf  # noqa: E402

_CHROME = json.loads((Path(__file__).parent / "fixtures" / "jd-page-chrome.json").read_text(encoding="utf-8"))


def _clean(name):
    s = _CHROME[name]
    return s["text"], jf.clean_jd_text(s["text"], s["title"], s["company"])


def test_clean_jd_text_strips_leading_and_trailing_page_chrome():
    raw, out = _clean("accenture")  # nav bar + "Discover where this job fits" footer
    assert raw.startswith("Careers Job Search Saved Jobs") and out.startswith("IMU CAL Manager")
    assert "Discover where this job fits" not in out and "Interview tips" not in out
    raw, out = _clean("successfactors")  # search bar + job-alert widget
    assert "receive an alert" not in out and out.startswith("ABL - Developer")
    raw, out = _clean("sap_alert_tail")  # alert widget at the end
    assert raw.endswith("Create Alert") and "receive an alert" not in out
    raw, out = _clean("hcl_page_dump")  # <title> + cookie banner + skip link; footer + consent manager
    assert "We use cookies" not in out[:300] and "Cookie Consent Manager" not in out
    assert out.endswith("totaled $14.8\xa0billion.")
    for name in ("accenture", "successfactors", "sap_alert_tail", "hcl_page_dump"):
        assert jf._assess(_clean(name)[1])["ok"], name


def test_clean_jd_text_keeps_chrome_when_the_rest_is_no_jd():
    # A page that fails (here banner_only: a company blurb plus the "leaving this site"
    # notice) is never trimmed into one that passes.
    raw, out = _clean("nagarro_leaving_site")
    assert not jf._assess(raw)["ok"] and out == raw
    # A lead block with JD signals in it is not chrome; a tail cut must leave a JD.
    jd = "Responsibilities: you will design and maintain billing systems. Requirements: 5+ years of Python. " * 4
    lead = "Responsibilities: you will lead the team. Requirements: 5+ years. Skip to main content " + jd
    assert jf.clean_jd_text(lead) == lead
    thin = "Engineer Pune Apply now. " * 6 + "Cookie Consent Manager When you visit any website"
    assert jf.clean_jd_text(thin) == thin
    assert jf.clean_jd_text("Skip to main content " + jd) == jd


def test_clean_jd_text_drops_broken_word_markup():
    raw, out = _clean("tcs_word_markup")
    assert "mso-" in raw and "mso-" not in out and 'style="' not in out
    assert "b. Connectivity and latency concerns" in out
    t = ('Knowledge of Snowflake. · < span style="font-family:"Calibri",sans-serif; mso-fareast-font-family:Calibri">'
         'Exposure to Python. p listparagraphcxsplast="" style="text-indent:-18.0pt;mso-list:l3 level1 lfo4; '
         'tab-stops:list 36.0pt">Network issues /p and latency, and/or p&l')
    assert jf.clean_jd_text(t) == "Knowledge of Snowflake. · Exposure to Python. Network issues and latency, and/or p&l"
    prose = 'Use a style="x" attribute? No: write "p style" in prose and a/b tests.'
    assert jf.clean_jd_text(prose) == prose
