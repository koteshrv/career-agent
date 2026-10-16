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

