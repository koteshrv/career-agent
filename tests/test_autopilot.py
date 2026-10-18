"""Upload resume + add API key -> background scraping, scoring and alerts.

Covers the auto-evaluate cap, match-alert selection, the startup migration, the
onboarding status endpoint, the canonical resume upload and the settings
contract. AI and Telegram calls are always mocked.
"""
import io
import json
from datetime import datetime, timezone
from unittest.mock import patch, MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core import auth
from backend.database import crud, schemas, models
from backend.database.database import get_db
from backend.services import ai_agent, api_engine, notifications


@pytest.fixture
def db_session():
    """Like conftest's, but on a StaticPool so TestClient's worker threads see the same in-memory DB."""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()
    engine.dispose()


@pytest.fixture
def resumes_dir(tmp_path, monkeypatch):
    d = tmp_path / "resumes"
    d.mkdir()
    monkeypatch.setattr(ai_agent, "RESUMES_DIR", d)
    return d


@pytest.fixture
def client(db_session):
    from backend.routers import onboarding, resumes, settings
    app = FastAPI()
    for r in (onboarding, resumes, settings):
        app.include_router(r.router)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[auth.get_current_user] = lambda: None
    return TestClient(app)


# ── Auto-evaluate after a sync ───────────────────────────────────────────────

def _new_jobs(n):
    return [{"url": f"https://acme.com/jobs/{i}"} for i in range(n)]


def test_auto_evaluate_caps_newest_first(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(gemini_api_key="k", max_eval_per_run=2))
    with patch.object(ai_agent, "list_resumes", return_value=["cv.pdf"]), \
         patch.object(api_engine, "bulk_evaluate_jobs") as bulk:
        api_engine.evaluate_new_jobs(db_session, _new_jobs(5))
    assert bulk.call_args.args[1] == [{"url": "https://acme.com/jobs/4"}, {"url": "https://acme.com/jobs/3"}]


@pytest.mark.parametrize("settings,resumes", [
    ({}, ["cv.pdf"]),                                   # gemini mode, no key
    ({"ai_mode": "cerebras", "gemini_api_key": "k"}, ["cv.pdf"]),  # key for the wrong mode
    ({"gemini_api_key": "k"}, []),                      # no resume
])
def test_auto_evaluate_skips_without_resume_or_ai(db_session, settings, resumes):
    crud.update_settings(db_session, schemas.SettingsBase(**settings))
    with patch.object(ai_agent, "list_resumes", return_value=resumes), \
         patch.object(api_engine, "bulk_evaluate_jobs") as bulk:
        api_engine.evaluate_new_jobs(db_session, _new_jobs(3))
    bulk.assert_not_called()


def test_auto_evaluate_runs_for_local_modes_without_key(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(ai_mode="cli_claude"))
    with patch("shutil.which", return_value="/usr/bin/claude"), \
         patch.object(ai_agent, "list_resumes", return_value=["cv.pdf"]), \
         patch.object(api_engine, "bulk_evaluate_jobs") as bulk:
        api_engine.evaluate_new_jobs(db_session, _new_jobs(1))
    bulk.assert_called_once()


def test_bulk_evaluate_uses_decrypted_key_and_alerts_once(db_session):
    _enable_telegram(db_session, gemini_api_key="plain-key")
    jobs = [models.Job(company=f"Co{i}", title="Engineer", url=f"https://co{i}.com/j", description="x" * 300) for i in (1, 2)]
    db_session.add_all(jobs)
    db_session.commit()
    processed = {j.url: {"text": "x" * 300, "fingerprint": "", "liveness": "alive", "content_passed": True} for j in jobs}
    scores = [{"id": jobs[0].id, "match_score": 90}, {"id": jobs[1].id, "match_score": 40}]

    async def fake_process_jobs(items, content_filter=None):
        return processed

    with patch.object(ai_agent, "extract_resume_text", return_value="resume"), \
         patch.object(api_engine, "process_jobs", fake_process_jobs), \
         patch.object(ai_agent, "batch_evaluate_jobs", return_value=scores) as evaluate, \
         patch("backend.services.notifications.requests.post", return_value=MagicMock(status_code=200)) as post:
        api_engine.bulk_evaluate_jobs(db_session, [{"url": j.url} for j in jobs])
    assert evaluate.call_args.args[2].gemini_api_key == "plain-key"  # not the Fernet ciphertext from the raw row
    assert post.call_count == 1 and "Co1" in post.call_args.kwargs["json"]["text"]
    assert "Co2" not in post.call_args.kwargs["json"]["text"]


# ── Match alerts ─────────────────────────────────────────────────────────────

def _job(db, i, score, alerted=False):
    job = models.Job(company=f"Co{i}", title=f"Engineer {i}", url=f"https://co{i}.com/j",
                     match_score=score, alerted_at=datetime.now(timezone.utc) if alerted else None)
    db.add(job)
    db.commit()
    return job


def _enable_telegram(db, **extra):
    crud.update_settings(db, schemas.SettingsBase(
        telegram_alerts_enabled=True, telegram_bot_token="fake-token", telegram_chat_id="1", **extra))


def test_alert_threshold_and_no_realert(db_session):
    _enable_telegram(db_session, alert_min_score=75)
    jobs = [_job(db_session, 1, 90, alerted=True), _job(db_session, 2, 80), _job(db_session, 3, 74)]
    ids = [j.id for j in jobs]
    with patch("backend.services.notifications.requests.post", return_value=MagicMock(status_code=200)) as post:
        assert notifications.notify_matches(db_session, ids) == 1
        assert notifications.notify_matches(db_session, ids) == 0  # already alerted
    assert post.call_count == 1
    msg = post.call_args.kwargs["json"]["text"]
    assert "Co2" in msg and "80" in msg and "https://co2.com/j" in msg
    assert "Co1" not in msg and "Co3" not in msg
    assert jobs[1].alerted_at is not None and jobs[2].alerted_at is None


def test_alert_caps_lines_and_counts_rest(db_session):
    _enable_telegram(db_session)
    ids = [_job(db_session, i, 80 + (i % 10)).id for i in range(18)]
    with patch("backend.services.notifications.requests.post", return_value=MagicMock(status_code=200)) as post:
        assert notifications.notify_matches(db_session, ids) == 18
    msg = post.call_args.kwargs["json"]["text"]
    assert msg.count("• ") == 15 and "+3 more" in msg


def test_alert_not_sent_or_stamped_when_telegram_off(db_session):
    crud.update_settings(db_session, schemas.SettingsBase(telegram_alerts_enabled=False))
    job = _job(db_session, 1, 95)
    with patch("backend.services.notifications.requests.post") as post:
        assert notifications.notify_matches(db_session, [job.id]) == 0
    post.assert_not_called()
    assert job.alerted_at is None


# ── Migration ────────────────────────────────────────────────────────────────

def test_migration_adds_columns_idempotently(tmp_path, monkeypatch):
    from backend.database import database
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as conn:  # a pre-existing DB from before these columns
        conn.execute(text("CREATE TABLE settings (id INTEGER PRIMARY KEY, min_match_score INTEGER)"))
        conn.execute(text("CREATE TABLE jobs (id INTEGER PRIMARY KEY, url TEXT)"))
        conn.execute(text("INSERT INTO settings (id) VALUES (1)"))
    monkeypatch.setattr(database, "engine", engine)
    database.ensure_db_schema()
    database.ensure_db_schema()  # second run must be a no-op, not an error

    cols = {t: {c["name"] for c in inspect(engine).get_columns(t)} for t in ("settings", "jobs")}
    assert {"alert_min_score", "max_eval_per_run"} <= cols["settings"]
    assert "alerted_at" in cols["jobs"]
    with engine.connect() as conn:
        assert conn.execute(text("SELECT alert_min_score, max_eval_per_run FROM settings")).one() == (75, 200)


# ── Onboarding status ────────────────────────────────────────────────────────

def test_onboarding_me_fresh_install(client, resumes_dir):
    body = client.get("/api/onboarding/me").json()
    assert (body["onboarding_completed"], body["has_resume"], body["has_ai_key"]) == (False, False, False)


def test_onboarding_me_ready(client, db_session, resumes_dir):
    (resumes_dir / "cv.txt").write_text("Backend engineer")
    crud.update_settings(db_session, schemas.SettingsBase(onboarding_completed=True, ai_mode="cerebras", cerebras_api_key="k"))
    body = client.get("/api/onboarding/me").json()
    assert (body["onboarding_completed"], body["has_resume"], body["has_ai_key"]) == (True, True, True)


def test_onboarding_me_local_mode_needs_no_key(client, db_session, resumes_dir):
    crud.update_settings(db_session, schemas.SettingsBase(ai_mode="ollama"))
    with patch("httpx.get") as probe:  # Ollama needs no key, only a reachable server
        assert client.get("/api/onboarding/me").json()["has_ai_key"] is True
    assert probe.call_args.args[0] == "http://localhost:11434/api/tags"


# ── Canonical resume upload ──────────────────────────────────────────────────

INTAKE = {"target_roles": ["Backend Engineer"], "keywords": ["Python"], "excludes": ["Intern"],
          "locations": ["Bengaluru, India"], "profile_narrative": "n"}


@pytest.mark.parametrize("path", ["/api/resumes/upload", "/api/onboarding/upload-resume"])
def test_upload_saves_profile_into_filter_fields(client, db_session, resumes_dir, path):
    crud.update_settings(db_session, schemas.SettingsBase(ai_mode="cli_claude"))
    with patch("shutil.which", return_value="/usr/bin/claude"), \
         patch.object(ai_agent, "_route_generation", return_value=json.dumps(INTAKE)) as gen:
        res = client.post(path, files={"file": ("cv.md", io.BytesIO(b"# Jane\nBackend engineer"), "text/markdown")})
    assert res.status_code == 200, res.text
    assert gen.call_args.args[1] == "cli_claude"  # routed via the current ai_mode
    body = res.json()
    assert body["profile"] == {k: INTAKE[k] for k in ("target_roles", "keywords", "excludes", "locations")}
    assert body["resumes"] == ["cv.md"]

    s = crud.get_settings(db_session)
    assert s.onboarding_completed is True
    assert json.loads(s.target_roles) == ["Backend Engineer"]
    assert json.loads(s.search_keywords) == ["Python"]
    assert json.loads(s.excludes) == ["Intern"]
    assert json.loads(s.location_prefs) == {"include": "Bengaluru, India"}


def test_upload_rejects_unsupported_type(client, resumes_dir):
    res = client.post("/api/resumes/upload", files={"file": ("cv.docx", io.BytesIO(b"x"), "application/octet-stream")})
    assert res.status_code == 400


# ── Settings contract ────────────────────────────────────────────────────────

def test_settings_secrets_are_masked_and_mask_round_trips(client, db_session):
    crud.update_settings(db_session, schemas.SettingsBase(telegram_bot_token="123456:SECRET-abcd", career_agent_cloud_token="node-token-wxyz"))
    body = client.get("/api/settings").json()
    assert "SECRET" not in body["telegram_bot_token"] and body["telegram_bot_token"].endswith("abcd")
    assert body["career_agent_cloud_token"].endswith("wxyz") and "node" not in body["career_agent_cloud_token"]
    assert body["alert_min_score"] == 75 and body["max_eval_per_run"] == 200

    body["alert_min_score"] = 80
    with patch("backend.services.scheduler.reschedule"):
        assert client.put("/api/settings", json=body).status_code == 200
    s = crud.get_settings(db_session)
    assert s.telegram_bot_token == "123456:SECRET-abcd"  # echoed mask didn't overwrite it
    assert s.alert_min_score == 80


def test_test_telegram(client, db_session):
    assert client.post("/api/settings/test-telegram").status_code == 400  # nothing saved yet
    _enable_telegram(db_session)
    with patch("backend.services.notifications.requests.post", return_value=MagicMock(status_code=200)) as post:
        assert client.post("/api/settings/test-telegram").json() == {"ok": True}
    assert post.call_args.kwargs["json"]["text"] == "CareerAgent test message"
    bad = MagicMock(status_code=400, json=lambda: {"description": "Bad Request: chat not found"})
    with patch("backend.services.notifications.requests.post", return_value=bad):
        res = client.post("/api/settings/test-telegram")
    assert res.status_code == 400 and "chat not found" in res.json()["detail"]
