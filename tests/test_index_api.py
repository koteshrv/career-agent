"""The local job index (/api/v1/*) that the self-hosted web UI reads its feed from."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core import auth
from backend.database import models
from backend.database.database import get_db
from backend.main import app


@pytest.fixture
def client():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    session.add_all([
        models.Job(company="Acme", title="Senior Backend Engineer", url="u1", location="Remote",
                   description="x" * 3000, status="NEW", match_score=82, match_reason="Great fit"),
        models.Job(company="Acme", title="Staff Data Scientist", url="u2", status="NEW"),
        models.Job(company="Globex", title="Backend Engineer Intern", url="u3", status="APPLIED"),
        models.Job(company="Hidden", title="Backend Engineer", url="u4", status="TRASH"),
    ])
    session.commit()

    def override_get_db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()
        session.close()
        engine.dispose()


@pytest.fixture
def auth_headers():
    return {"Authorization": f"Bearer {auth.create_token()}"}


def test_requires_a_token(client):
    assert client.get("/api/v1/jobs").status_code == 401


def test_feed_hides_trash_and_counts_the_rest(client, auth_headers):
    body = client.get("/api/v1/jobs", headers=auth_headers).json()
    assert body["total"] == 3
    assert body["has_more"] is False
    assert "Hidden" not in [j["company"] for j in body["jobs"]]
    # The list carries no description (the detail call does) but does carry the local score.
    assert "description" not in body["jobs"][0]
    assert [j["match_score"] for j in body["jobs"] if j["title"].startswith("Senior")] == [82]


def test_keywords_are_alternatives_and_exclusions_drop_titles(client, auth_headers):
    both = client.get("/api/v1/jobs?q=backend,scientist", headers=auth_headers).json()
    assert both["total"] == 3
    filtered = client.get("/api/v1/jobs?q=backend,scientist&exclude=intern", headers=auth_headers).json()
    assert filtered["total"] == 2
    by_company = client.get("/api/v1/jobs?company=globex", headers=auth_headers).json()
    assert by_company["total"] == 1


def test_paging_reports_more(client, auth_headers):
    first = client.get("/api/v1/jobs?limit=2", headers=auth_headers).json()
    assert len(first["jobs"]) == 2 and first["has_more"] is True
    second = client.get("/api/v1/jobs?limit=2&offset=2", headers=auth_headers).json()
    assert len(second["jobs"]) == 1 and second["has_more"] is False


def test_detail_carries_the_description_and_excerpt_is_capped(client, auth_headers):
    job_id = client.get("/api/v1/jobs?q=senior", headers=auth_headers).json()["jobs"][0]["id"]
    assert len(client.get(f"/api/v1/jobs/{job_id}", headers=auth_headers).json()["job"]["description"]) == 3000
    listed = client.get("/api/v1/jobs?q=senior&include=excerpt", headers=auth_headers).json()["jobs"][0]
    assert len(listed["excerpt"]) == 2000
    assert client.get("/api/v1/jobs/nope", headers=auth_headers).status_code == 404


def test_facets_and_report(client, auth_headers):
    companies = client.get("/api/v1/companies", headers=auth_headers).json()
    assert companies["totals"] == {"companies": 2, "active_jobs": 3}
    assert companies["companies"][0] == {"name": "Acme", "job_count": 2}

    job_id = client.get("/api/v1/jobs?company=globex", headers=auth_headers).json()["jobs"][0]["id"]
    assert client.post("/api/v1/jobs/report", json={"job_id": job_id, "reason": "dead_link"}, headers=auth_headers).status_code == 200
    # Reported postings leave the pipeline's status set and stay out of the way.
    assert client.get("/api/jobs?status=APPLIED", headers=auth_headers).json() == []


def test_pipeline_reads_and_writes_statuses(client, auth_headers):
    created = client.post("/api/jobs", json={"company": "Datadog", "title": "SRE", "status": "APPLIED"}, headers=auth_headers).json()
    assert created["status"] == "APPLIED" and created["external_id"] == "manual"

    staged = client.get("/api/jobs?status=applied", headers=auth_headers).json()
    assert {j["company"] for j in staged} == {"Datadog", "Globex"}

    client.post("/api/jobs/bulk-status", json={"ids": [created["id"]], "status": "OFFER"}, headers=auth_headers)
    assert client.get("/api/jobs?status=OFFER", headers=auth_headers).json()[0]["id"] == created["id"]
