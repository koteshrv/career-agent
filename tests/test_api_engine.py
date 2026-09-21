from backend import models
from backend.api_engine import (
    check_keywords_and_location,
    record_job,
    has_been_notified,
)

USER = 1
OTHER_USER = 2


# ── check_keywords_and_location ─────────────────────────────────────────────

def test_rejects_seniority_titles_regardless_of_keywords():
    kws, locs = ["engineer"], ["india"]
    negatives = ["manager", "director", "vp", "principal", "lead"]
    for title in ["Engineering Manager", "Senior Director", "VP Engineering", "Principal Engineer", "Team Lead"]:
        assert not check_keywords_and_location(title, "Bangalore, India", kws, locs, negative_keywords=negatives)

def test_accepts_matching_location():
    assert check_keywords_and_location("Software Engineer", "Bangalore, India", ["engineer"], ["india", "bangalore"])

def test_rejects_non_matching_location():
    assert not check_keywords_and_location("Software Engineer", "New York, USA", ["engineer"], ["india", "bangalore"])

def test_empty_location_is_treated_as_a_match():
    # No location string on the posting shouldn't disqualify it — let the AI decide.
    assert check_keywords_and_location("Software Engineer", "", ["engineer"], ["india"])


# ── record_job / has_been_notified (DB-backed) ──────────────────────────────

def test_record_job_creates_new_job(db_session):
    job = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/1", "Remote")
    db_session.commit()
    assert job.company == "Acme"
    assert job.status == "NEW"

def test_record_job_is_idempotent_for_active_jobs(db_session):
    first = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/1", "Remote")
    db_session.commit()
    first.status = "APPLIED"
    db_session.commit()

    second = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/1", "Remote")
    assert second.id == first.id
    assert second.status == "APPLIED"  # untouched — must not reset an active application

def test_record_job_resurfaces_trashed_jobs(db_session):
    job = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/2", "Remote")
    db_session.commit()
    job.status = "TRASH"
    db_session.commit()

    resurfaced = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/2", "Remote")
    assert resurfaced.id == job.id
    assert resurfaced.status == "NEW"
    assert resurfaced.match_score is None

def test_record_job_resurfaces_rejected_and_ignored_jobs(db_session):
    for status in ("REJECTED", "IGNORED"):
        job = record_job(db_session, USER, "Acme", "Backend Engineer", f"https://acme.com/jobs/{status}", "Remote")
        db_session.commit()
        job.status = status
        db_session.commit()

        resurfaced = record_job(db_session, USER, "Acme", "Backend Engineer", f"https://acme.com/jobs/{status}", "Remote")
        assert resurfaced.status == "NEW"

def test_has_been_notified_true_for_recent_active_job(db_session):
    record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/3", "Remote")
    db_session.commit()
    assert has_been_notified(db_session, USER, "https://acme.com/jobs/3") is True

def test_has_been_notified_false_for_unseen_url(db_session):
    assert has_been_notified(db_session, USER, "https://acme.com/jobs/never-seen") is False

def test_has_been_notified_false_for_trashed_job(db_session):
    job = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/4", "Remote")
    db_session.commit()
    job.status = "TRASH"
    db_session.commit()
    # A trashed job should be treated as "not notified" so it can resurface on rescrape.
    assert has_been_notified(db_session, USER, "https://acme.com/jobs/4") is False

def test_record_job_and_has_been_notified_are_isolated_per_user(db_session):
    # Two different users syncing the exact same posting URL must not collide or leak.
    record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/shared", "Remote")
    db_session.commit()
    assert has_been_notified(db_session, USER, "https://acme.com/jobs/shared") is True
    assert has_been_notified(db_session, OTHER_USER, "https://acme.com/jobs/shared") is False

    other_job = record_job(db_session, OTHER_USER, "Acme", "Backend Engineer", "https://acme.com/jobs/shared", "Remote")
    db_session.commit()
    user_job = record_job(db_session, USER, "Acme", "Backend Engineer", "https://acme.com/jobs/shared", "Remote")
    assert other_job.id != user_job.id

def test_record_job_persists_description(db_session):
    job = record_job(db_session, USER, "Stripe", "Staff Engineer", "https://stripe.com/jobs/1", "Remote", description="Exciting role building payments infrastructure.")
    db_session.commit()
    assert job.description == "Exciting role building payments infrastructure."

def test_check_keywords_and_location_resolves_via_geo_service(db_session):
    # Tests that GeoNames resolver correctly matches city/country relationships
    # Dublin, Ireland should match preference for "ireland"
    assert check_keywords_and_location("Software Engineer", "Dublin, Ireland", ["engineer"], ["ireland"])
    # Bengaluru should match "india"
    assert check_keywords_and_location("Software Engineer", "Bengaluru", ["engineer"], ["india"])

