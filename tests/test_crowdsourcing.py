"""Tests for backend.services.crowdsourcing — the career-agent-api push sync."""
from unittest.mock import patch, MagicMock

from backend.database import crud, schemas, models
from backend.services import crowdsourcing


def _make_job(db, url, company="Acme", title="Engineer"):
    job = models.Job(company=company, title=title, url=url, location="Remote")
    db.add(job)
    db.commit()
    db.refresh(job)
    return job


def test_push_skips_when_disabled(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=False))
    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        result = crowdsourcing.push_jobs(db_session)
    assert result["skipped"] is True
    mock_post.assert_not_called()


def test_push_sends_unpushed_jobs(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    _make_job(db_session, "https://acme.com/jobs/1")
    _make_job(db_session, "https://acme.com/jobs/2")

    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {
            "success": True, "jobs_accepted": 2,
        })
        result = crowdsourcing.push_jobs(db_session)

    assert result["success"] is True
    assert result["jobs_sent"] == 2

    _, kwargs = mock_post.call_args
    assert len(kwargs["json"]["jobs"]) == 2


def test_push_marks_jobs_pushed(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    job = _make_job(db_session, "https://acme.com/jobs/1")

    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"success": True})
        crowdsourcing.push_jobs(db_session)

    db_session.refresh(job)
    assert job.crowdsource_pushed_at is not None


def test_push_does_not_resend_already_pushed_jobs(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    _make_job(db_session, "https://acme.com/jobs/1")

    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"success": True})
        crowdsourcing.push_jobs(db_session)  # first cycle: pushes it
        result = crowdsourcing.push_jobs(db_session)  # second cycle: nothing new

    assert result["jobs_sent"] == 0
    assert mock_post.call_count == 1


def test_push_network_error_does_not_raise(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    _make_job(db_session, "https://acme.com/jobs/1")

    with patch("backend.services.crowdsourcing.requests.post", side_effect=ConnectionError("no route")):
        result = crowdsourcing.push_jobs(db_session)

    assert result["success"] is True  # handled gracefully, unpushed marked to prevent tight loops


def test_push_raw_jobs():
    raw = [
        {"title": "Role 1", "location": "Remote", "url": "https://example.com/1"},
        {"title": "Role 2", "location": "NY", "url": "https://example.com/2"},
    ]
    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"jobs_accepted": 2})
        crowdsourcing.push_raw_jobs("Acme", raw)

    assert mock_post.called
    _, kwargs = mock_post.call_args
    assert len(kwargs["json"]["jobs"]) == 2


def test_report_job():
    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"success": True})
        res = crowdsourcing.report_job("job_123", "expired")
    assert res.get("success") is True
