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
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True, career_agent_cloud_token="tok"))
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
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True, career_agent_cloud_token="tok"))
    job = _make_job(db_session, "https://acme.com/jobs/1")

    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"success": True})
        crowdsourcing.push_jobs(db_session)

    db_session.refresh(job)
    assert job.crowdsource_pushed_at is not None


def test_push_does_not_resend_already_pushed_jobs(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True, career_agent_cloud_token="tok"))
    _make_job(db_session, "https://acme.com/jobs/1")

    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"success": True})
        crowdsourcing.push_jobs(db_session)  # first cycle: pushes it
        result = crowdsourcing.push_jobs(db_session)  # second cycle: nothing new

    assert result["jobs_sent"] == 0
    assert mock_post.call_count == 1


def test_push_network_error_does_not_raise(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True, career_agent_cloud_token="tok"))
    _make_job(db_session, "https://acme.com/jobs/1")

    with patch("backend.services.crowdsourcing.requests.post", side_effect=ConnectionError("no route")):
        result = crowdsourcing.push_jobs(db_session)

    assert result["success"] is True  # handled gracefully, unpushed marked to prevent tight loops


def test_push_raw_jobs():
    raw = [
        {"title": "Role 1", "location": "Remote", "url": "https://example.com/1"},
        {"title": "Role 2", "location": "NY", "url": "https://example.com/2"},
    ]
    with patch("backend.services.crowdsourcing._cloud_token", return_value="tok"), \
         patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"jobs_accepted": 2})
        crowdsourcing.push_raw_jobs("Acme", raw)

    assert mock_post.called
    _, kwargs = mock_post.call_args
    assert len(kwargs["json"]["jobs"]) == 2


def test_report_job():
    with patch("backend.services.crowdsourcing._cloud_token", return_value="tok"), \
         patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {"success": True})
        res = crowdsourcing.report_job("job_123", "expired")
    assert res.get("success") is True


# --- Delta-sync pull (CROWDSOURCE_NETWORK_ROADMAP Phase 3) ---

from backend.services.jd_fetcher import compute_job_fingerprint


def test_check_network_fingerprints_returns_empty_offline():
    with patch("backend.services.crowdsourcing.requests.post", side_effect=OSError("no network")):
        assert crowdsourcing.check_network_fingerprints(["a" * 64], token="tok") == {}


def test_check_network_fingerprints_parses_indexed_map():
    fp = "a" * 64
    with patch("backend.services.crowdsourcing.requests.post") as mock_post:
        mock_post.return_value = MagicMock(status_code=200, json=lambda: {
            "indexed": {fp: {"structured_metadata": "{\"yoe\": 3}"}},
            "missing_fingerprints": [],
        })
        result = crowdsourcing.check_network_fingerprints([fp], token="tok")
    assert result[fp]["structured_metadata"] == "{\"yoe\": 3}"
    _, kwargs = mock_post.call_args
    assert kwargs["json"] == {"job_fingerprints": [fp]}
    assert kwargs["headers"]["Authorization"] == "Bearer tok"


def test_prefill_populates_structured_metadata_and_fingerprint(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    settings = crud.get_settings(db_session)
    job = _make_job(db_session, "https://acme.com/jobs/42?utm_source=x")
    fp = compute_job_fingerprint(job.url)

    with patch("backend.services.crowdsourcing.check_network_fingerprints") as mock_check:
        mock_check.return_value = {fp: {"structured_metadata": {"min_yoe": 3}}}
        filled = crowdsourcing.prefill_jobs_from_network(db_session, [job], settings)

    assert filled == 1
    db_session.refresh(job)
    assert '"min_yoe": 3' in job.structured_metadata
    assert job.job_fingerprint == fp


def test_prefill_skips_jobs_that_already_have_metadata(db_session):
    settings = crud.get_settings(db_session)
    job = _make_job(db_session, "https://acme.com/jobs/43")
    job.structured_metadata = "{}"
    db_session.commit()

    with patch("backend.services.crowdsourcing.check_network_fingerprints") as mock_check:
        filled = crowdsourcing.prefill_jobs_from_network(db_session, [job], settings)

    assert filled == 0
    mock_check.assert_not_called()


def test_prefill_disabled_by_delta_sync_flag(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsource_delta_sync=False))
    settings = crud.get_settings(db_session)
    job = _make_job(db_session, "https://acme.com/jobs/44")

    with patch("backend.services.crowdsourcing.check_network_fingerprints") as mock_check:
        assert crowdsourcing.prefill_jobs_from_network(db_session, [job], settings) == 0
    mock_check.assert_not_called()


def test_prefill_disabled_by_community_participation_toggle(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=False))
    settings = crud.get_settings(db_session)
    job = _make_job(db_session, "https://acme.com/jobs/45")

    with patch("backend.services.crowdsourcing.check_network_fingerprints") as mock_check:
        assert crowdsourcing.prefill_jobs_from_network(db_session, [job], settings) == 0
    mock_check.assert_not_called()


def test_prefill_offline_is_a_clean_noop(db_session):
    settings = crud.get_settings(db_session)
    job = _make_job(db_session, "https://acme.com/jobs/46")

    with patch("backend.services.crowdsourcing.requests.post", side_effect=OSError("no network")):
        assert crowdsourcing.prefill_jobs_from_network(db_session, [job], settings) == 0
    db_session.refresh(job)
    assert job.structured_metadata is None


def test_prefill_never_duplicates_unique_fingerprint(db_session):
    """Two cross-listed URLs canonicalizing to the same fingerprint must not
    both get the UNIQUE job_fingerprint column assigned."""
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    settings = crud.get_settings(db_session)
    j1 = _make_job(db_session, "https://acme.com/jobs/47?utm_source=a")
    j2 = _make_job(db_session, "https://acme.com/jobs/47?utm_source=b")
    fp = compute_job_fingerprint(j1.url)
    assert fp == compute_job_fingerprint(j2.url)

    with patch("backend.services.crowdsourcing.check_network_fingerprints") as mock_check:
        mock_check.return_value = {fp: {"structured_metadata": "{\"min_yoe\": 1}"}}
        filled = crowdsourcing.prefill_jobs_from_network(db_session, [j1, j2], settings)

    assert filled == 2
    assert j1.structured_metadata and j2.structured_metadata
    assert [j1.job_fingerprint, j2.job_fingerprint] == [None, None]


# --- Hosted-API auth: x-node-token on every call, silent skip without a token ---

def test_every_hosted_call_sends_node_token(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True, career_agent_cloud_token="tok"))
    _make_job(db_session, "https://acme.com/jobs/1")
    ok = MagicMock(status_code=200, json=lambda: {"jobs_accepted": 1, "indexed": {}})
    with patch("backend.services.crowdsourcing._cloud_token", return_value="tok"), \
         patch("backend.services.crowdsourcing.requests.post", return_value=ok) as mock_post:
        crowdsourcing.push_jobs(db_session)
        crowdsourcing.push_raw_jobs("Acme", [{"title": "Role", "url": "https://example.com/1"}])
        crowdsourcing.check_network_fingerprints(["a" * 64], token="tok")
        crowdsourcing.report_job("job_1", "expired")
    assert mock_post.call_count == 4
    for call in mock_post.call_args_list:
        assert call.kwargs["headers"]["x-node-token"] == "tok"


def test_no_token_skips_push_and_prefill_silently(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(crowdsourcing_enabled=True))
    job = _make_job(db_session, "https://acme.com/jobs/1")
    with patch("backend.services.crowdsourcing._cloud_token", return_value=None), \
         patch("backend.services.crowdsourcing.requests.post") as mock_post, \
         patch("backend.services.crowdsourcing.logger") as mock_log:
        result = crowdsourcing.push_jobs(db_session)
        crowdsourcing.push_raw_jobs("Acme", [{"title": "Role", "url": "https://example.com/1"}])
        filled = crowdsourcing.prefill_jobs_from_network(db_session, [job], crud.get_settings(db_session))
    mock_post.assert_not_called()
    mock_log.warning.assert_not_called()
    assert result["skipped"] is True and filled == 0
    db_session.refresh(job)
    assert job.crowdsource_pushed_at is None  # still pushed once a token is set


# --- Sharing is opt-in --------------------------------------------------------

def test_sharing_is_off_by_default_even_with_a_token(db_session):
    """A fresh install has crowdsourcing_enabled False; a token alone pushes nothing."""
    crud.update_settings(db_session, schemas.SettingsBase(career_agent_cloud_token="tok"))
    assert crud.get_settings(db_session).crowdsourcing_enabled is False
    job = _make_job(db_session, "https://acme.com/jobs/90")
    with patch("backend.services.crowdsourcing.requests.post") as mock_post, \
         patch("backend.database.database.SessionLocal", return_value=db_session):
        crowdsourcing.push_jobs(db_session)
        crowdsourcing.push_raw_jobs("Acme", [{"title": "Role", "url": "https://example.com/1"}])
        crowdsourcing.prefill_jobs_from_network(db_session, [job], crud.get_settings(db_session))
    mock_post.assert_not_called()


def test_null_flag_from_an_old_row_counts_as_off():
    from types import SimpleNamespace
    assert crowdsourcing.sharing_enabled(SimpleNamespace(crowdsourcing_enabled=None)) is False
    assert crowdsourcing.sharing_enabled(SimpleNamespace()) is False
    assert crowdsourcing.sharing_enabled(SimpleNamespace(crowdsourcing_enabled=True)) is True
