"""GET /api/onboarding/me says why the AI provider can't run, so the first-run wizard can show it."""
from backend.database import crud, schemas
from test_autopilot import client, db_session, resumes_dir  # noqa: F401  (pytest fixtures)


def test_me_names_the_ai_problem(client, db_session, resumes_dir):
    body = client.get("/api/onboarding/me").json()
    assert body["has_ai_key"] is False
    assert "gemini_api_key" in body["ai_problem"]

    crud.update_settings(db_session, schemas.SettingsBase(ai_mode="cerebras", cerebras_api_key="k"))
    body = client.get("/api/onboarding/me").json()
    assert (body["has_ai_key"], body["ai_problem"]) == (True, None)
