import json
import pytest
from backend.database import models
from backend.services.common import (
    load_filter_rules,
    check_keywords_and_location,
)
from backend.services.api_engine import hamming_distance

USER = 1

def test_level_1_load_filter_rules_extracts_positive_and_negative(db_session):
    user = models.User(
        id=USER,
        email="dev@example.com",
        target_roles=json.dumps(["Staff API Platform Engineer", "Senior Backend Engineer"]),
        excludes=json.dumps(["Salesforce", "SAP", "iOS", "Android", "Junior", "PHP"]),
    )
    db_session.add(user)
    db_session.commit()

    rules = load_filter_rules(db_session, USER)
    
    # Positive keywords must include terms/phrases from target_roles
    assert any("engineer" in p.lower() or "backend" in p.lower() or "api" in p.lower() for p in rules["positive"])
    
    # Negative keywords must strictly follow user excludes (no hardcoded seniority drops)
    negatives = [n.lower() for n in rules["negative"]]
    assert "salesforce" in negatives
    assert "sap" in negatives
    assert "ios" in negatives
    assert "android" in negatives
    assert "junior" in negatives
    assert "php" in negatives
    # Intern & director are not excluded unless explicitly listed by user
    assert "intern" not in negatives
    assert "director" not in negatives


def test_level_2_check_jd_content_zero_token_dealbreaker():
    from backend.services.common import check_jd_content

    excludes = ["PHP", "Salesforce", "WordPress", "SAP", "iOS"]

    clean_jd = "We are seeking a Senior Backend Engineer proficient in Python, FastAPI, PostgreSQL, and AWS."
    passed, term = check_jd_content(clean_jd, excludes)
    assert passed
    assert term is None

    dirty_jd = "Looking for a full stack engineer with deep experience in PHP and Laravel."
    passed, term = check_jd_content(dirty_jd, excludes)
    assert not passed
    assert term.lower() == "php"

    salesforce_jd = "Experience building custom applications on the Salesforce platform with Apex."
    passed, term = check_jd_content(salesforce_jd, excludes)
    assert not passed
    assert term.lower() == "salesforce"
    negatives = ["salesforce", "sap", "ios", "android", "junior", "intern", "php"]
    keywords = ["engineer", "developer", "backend"]
    locations = ["india"]

    # Target roles should pass
    assert check_keywords_and_location("Senior Backend Engineer", "Bangalore, India", keywords, locations, negatives)
    assert check_keywords_and_location("API Platform Engineer", "Bangalore, India", keywords, locations, negatives)

    # Excluded titles must fail regardless of having 'developer' or 'engineer'
    assert not check_keywords_and_location("Salesforce Developer", "Bangalore, India", keywords, locations, negatives)
    assert not check_keywords_and_location("SAP Consultant", "Bangalore, India", keywords, locations, negatives)
    assert not check_keywords_and_location("Junior Software Engineer", "Bangalore, India", keywords, locations, negatives)
    assert not check_keywords_and_location("iOS Engineer", "Bangalore, India", keywords, locations, negatives)
    assert not check_keywords_and_location("Android Developer", "Bangalore, India", keywords, locations, negatives)
    assert not check_keywords_and_location("PHP Backend Developer", "Bangalore, India", keywords, locations, negatives)
    assert not check_keywords_and_location("Engineering Intern", "Bangalore, India", keywords, locations, negatives)


def test_level_3_simhash_hamming_distance_deduplication():
    # Identical or near-identical fingerprints (<= 5 bits distance) are flagged as duplicates
    fp1 = "72c058d50f69d329"
    fp2 = "72c058d50f69d328" # 1 bit difference
    assert hamming_distance(fp1, fp2) == 1
    assert hamming_distance(fp1, fp2) <= 5

    # Completely different fingerprints are not duplicates
    fp_different = "ffffffffffffffff"
    assert hamming_distance("0000000000000000", fp_different) == 64
    assert hamming_distance("0000000000000000", fp_different) > 5


def test_record_and_commit_jobs_persists_description_and_fingerprint(db_session):
    from backend.services.common import record_job, commit_jobs

    user = models.User(id=2, email="user2@example.com")
    db_session.add(user)
    db_session.commit()

    # 1. Test record_job directly with description & fingerprint
    job1 = record_job(
        db_session,
        user_id=2,
        company="TechCorp",
        title="Backend Engineer",
        url="https://techcorp.com/jobs/1",
        location="Remote",
        description="Full stack python backend responsibilities...",
        fingerprint="abcd1234abcd1234"
    )
    db_session.commit()

    assert job1.description == "Full stack python backend responsibilities..."
    assert job1.fingerprint == "abcd1234abcd1234"

    # 2. Test commit_jobs batch persisting descriptions and fingerprints
    batch = [
        {
            "company": "ScaleAI",
            "title": "Data Engineer",
            "url": "https://scaleai.com/jobs/2",
            "location": "SF",
            "description": "Distributed systems, Kafka, Spark...",
            "fingerprint": "1234ef561234ef56"
        }
    ]
    ok = commit_jobs(db_session, 2, batch)
    assert ok is True

    saved = db_session.query(models.Job).filter(models.Job.url == "https://scaleai.com/jobs/2").first()
    assert saved is not None
    assert saved.description == "Distributed systems, Kafka, Spark..."
    assert saved.fingerprint == "1234ef561234ef56"


