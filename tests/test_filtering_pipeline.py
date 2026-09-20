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
    
    # Negative keywords must include excludes + default seniority drops
    negatives = [n.lower() for n in rules["negative"]]
    assert "salesforce" in negatives
    assert "sap" in negatives
    assert "ios" in negatives
    assert "android" in negatives
    assert "intern" in negatives
    assert "director" in negatives


def test_level_1_title_filter_rejects_excluded_roles():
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

