"""/api/ai/autofill-map and /api/ai/draft-answer for the unified browser extension.
The AI is mocked (ai_agent._route_generation); nothing real is called."""
import json
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core import auth
from backend.database import models
from backend.database.database import get_db
from backend.main import app
from backend.routers import ai_extension
from backend.services import ai_agent


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    session = sessionmaker(bind=engine)()
    models.Settings.__table__.create(bind=engine)
    models.Knowledge.__table__.create(bind=engine)
    session.add(models.Settings(ai_mode="ollama", resume_text="Priya Rao. Backend engineer at Acme Labs 2021-2025: built the payments ledger in Go."))
    session.commit()
    yield session
    session.close()
    engine.dispose()


@pytest.fixture
def client(db):
    app.dependency_overrides[get_db] = lambda: db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_db, None)


AUTH = {"Authorization": f"Bearer {auth.create_token()}"}
FIELDS = [
    {"label": "First Name*", "type": "text"},
    {"label": "Expected CTC (in LPA)", "type": "text"},
    {"label": "Gender", "type": "select", "options": ["Male", "Female", "Decline to self-identify"]},
    {"label": "Are you a protected veteran?", "type": "select", "options": ["Yes", "No"]},
    {"label": "Why do you want to work here?", "type": "textarea"},
]


def _model_maps(prompt, mode, settings, **_):
    # Answers for the fields in prompt order; one invented key that must be clamped to "unknown".
    return "```json\n" + json.dumps({"mappings": [
        {"i": 0, "key": "firstName", "shape": "text"},
        {"i": 1, "key": "expectedCtcLpa", "shape": "lpa"},
        {"i": 2, "key": "favouriteColour", "shape": "rainbow"},
    ]}) + "\n```"


@pytest.mark.parametrize("path,body", [
    ("/api/ai/autofill-map", {"fields": FIELDS}),
    ("/api/ai/draft-answer", {"question": "Why us?", "job": {}}),
])
def test_both_routes_need_the_bearer_token(client, path, body):
    with patch.object(ai_agent, "_route_generation") as gen:
        assert client.post(path, json=body).status_code == 401
        assert client.post(path, json=body, headers={"Authorization": "Bearer forged.token"}).status_code == 401
    gen.assert_not_called()


def test_map_short_circuits_eeo_batches_the_rest_once_and_caches(client, db):
    with patch.object(ai_agent, "_route_generation", side_effect=_model_maps) as gen:
        r = client.post("/api/ai/autofill-map", json={"fields": FIELDS}, headers=AUTH)
    assert r.status_code == 200, r.text
    assert r.json()["mappings"] == [
        {"label": "First Name*", "key": "firstName", "shape": "text"},
        {"label": "Expected CTC (in LPA)", "key": "expectedCtcLpa", "shape": "lpa"},
        {"label": "Gender", "key": "eeo"},
        {"label": "Are you a protected veteran?", "key": "eeo"},
        {"label": "Why do you want to work here?", "key": "unknown"},
    ]
    gen.assert_called_once()
    prompt, mode = gen.call_args.args[0], gen.call_args.args[1]
    assert mode == "ollama", "runs on the configured provider"
    assert "Gender" not in prompt and "veteran" not in prompt, "EEO labels never reach the model"
    assert all(k in prompt for k in ai_extension.CANONICAL_KEYS)

    # Same labels (normalized: case, asterisk, spacing) come from the cache; only the new one is asked.
    again = [{"label": "first name", "type": "text"}, {"label": "Expected  CTC (in LPA)", "type": "text"},
             {"label": "Why do you want to work here?", "type": "textarea"}, {"label": "Notice period (in days)", "type": "text"}]
    with patch.object(ai_agent, "_route_generation", return_value='{"mappings": [{"i": 0, "key": "noticeDays", "shape": "days"}]}') as gen:
        r = client.post("/api/ai/autofill-map", json={"fields": again}, headers=AUTH)
    assert [m["key"] for m in r.json()["mappings"]] == ["firstName", "expectedCtcLpa", "unknown", "noticeDays"]
    asked = gen.call_args.args[0]
    assert gen.call_count == 1 and "Notice period" in asked and "Expected" not in asked and "Why do you want" not in asked
    assert db.query(ai_extension.AutofillMapCache).count() == 4


def test_options_are_part_of_the_cache_key():
    a = ai_extension.FormField(label="Notice period", type="select", options=["15 days", "30 days"])
    b = ai_extension.FormField(label="Notice period", type="select", options=["1 month", "2 months"])
    assert ai_extension.cache_key(a) != ai_extension.cache_key(b)
    assert ai_extension.cache_key(a) == ai_extension.cache_key(ai_extension.FormField(label="notice period ", options=["30 days", "15 days"]))


def test_all_eeo_needs_no_model(client):
    with patch.object(ai_agent, "_route_generation") as gen:
        r = client.post("/api/ai/autofill-map", json={"fields": FIELDS[2:4]}, headers=AUTH)
    assert [m["key"] for m in r.json()["mappings"]] == ["eeo", "eeo"]
    gen.assert_not_called()


def test_unconfigured_provider_is_a_503_with_the_reason(client):
    with patch.object(ai_agent, "_route_generation", return_value="Error: AI mode 'ollama' needs an Ollama URL"):
        r = client.post("/api/ai/autofill-map", json={"fields": FIELDS[:1]}, headers=AUTH)
    assert r.status_code == 503
    assert r.json() == {"code": "ai_unconfigured", "error": "AI mode 'ollama' needs an Ollama URL"}


def test_draft_is_grounded_in_the_resume_and_capped(client):
    long = " ".join(["word"] * 400)
    with patch.object(ai_agent, "extract_resume_text", return_value=""), \
         patch.object(ai_agent, "_route_generation", return_value=json.dumps({"answer": long, "grounded": True, "notes": ""})) as gen:
        r = client.post("/api/ai/draft-answer", headers=AUTH, json={
            "question": "Describe a system you built.", "job": {"title": "SDE 2", "company": "Stripe", "excerpt": "Payments infra"}})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["grounded"] is True and len(out["answer"].split()) == 250
    prompt = gen.call_args.args[0]
    assert "payments ledger in Go" in prompt, "the stored resume text is the grounding"
    assert "Never invent" in prompt and "Describe a system you built." in prompt and "Payments infra" in prompt


def test_draft_without_any_resume_or_notes_does_not_call_the_model(client, db):
    db.query(models.Settings).update({"resume_text": None})
    db.commit()
    with patch.object(ai_agent, "extract_resume_text", return_value=""), patch.object(ai_agent, "_route_generation") as gen:
        r = client.post("/api/ai/draft-answer", headers=AUTH, json={"question": "Why us?"})
    assert r.json()["answer"] == "" and r.json()["grounded"] is False and "resume" in r.json()["notes"]
    gen.assert_not_called()


def test_draft_uses_knowledge_base_notes(client, db):
    db.add(models.Knowledge(id="k1", text="Led the 2024 migration of 40 services to Kubernetes."))
    db.commit()
    with patch.object(ai_agent, "extract_resume_text", return_value=""), \
         patch.object(ai_agent, "_route_generation", return_value='{"answer": "I led a migration.", "grounded": true}') as gen:
        r = client.post("/api/ai/draft-answer", headers=AUTH, json={"question": "Tell us about leadership."})
    assert r.json() == {"answer": "I led a migration.", "grounded": True, "notes": ""}
    assert "40 services to Kubernetes" in gen.call_args.args[0]


def test_bad_model_json_is_a_502(client):
    with patch.object(ai_agent, "extract_resume_text", return_value=""), \
         patch.object(ai_agent, "_route_generation", return_value="Sure! Here is your answer."):
        r = client.post("/api/ai/draft-answer", headers=AUTH, json={"question": "Why us?"})
    assert r.status_code == 502 and r.json()["code"] == "upstream"
