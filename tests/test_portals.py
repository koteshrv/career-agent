"""First-sync scope and the portals selection API (GET /api/portals, toggle,
bulk, presets). Reads the real providers.json; no network."""
import json
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core import auth
from backend.database import models
from backend.database.database import get_db
from backend.services import api_engine
from backend.services.common import DEFAULT_SYNC_COMPANIES, default_sync_companies, load_targets

TARGETS = load_targets()
BY_NAME = {t["company"]: t for t in TARGETS}


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(bind=engine)
    session = sessionmaker(bind=engine)()
    yield session
    session.close()
    engine.dispose()


@pytest.fixture
def client(db):
    from backend.routers import portals
    app = FastAPI()
    app.include_router(portals.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[auth.get_current_user] = lambda: None
    return TestClient(app)


def test_curated_default_is_real_diverse_and_not_it_services(db):
    picked = default_sync_companies(db, TARGETS)
    assert picked == list(DEFAULT_SYNC_COMPANIES) and 20 <= len(picked) <= 60
    assert all(BY_NAME[c].get("domain") not in ("it-services", "consulting") for c in picked)


def test_prefs_pick_fitting_companies_capped_at_60(db):
    db.add(models.Settings(location_prefs=json.dumps({"include": "Hyderabad"})))
    db.commit()
    picked = default_sync_companies(db, TARGETS)
    assert len(picked) <= 60 and len(set(picked)) == len(picked)
    fitting = [c for c in picked if "hyderabad" in json.dumps(BY_NAME[c]).lower()]
    assert fitting and picked[:len(fitting)] == fitting  # fits first, curated top-up after


def test_first_sync_walks_the_curated_default_not_the_first_500(db):
    walked = []
    with patch.object(api_engine, "process_universal_api", side_effect=lambda db, t, *a, **k: walked.append(t["company"])), \
         patch.object(api_engine, "load_targets", return_value=TARGETS):
        api_engine.run_api_sync(db)
    assert sorted(walked) == sorted(DEFAULT_SYNC_COMPANIES)


def test_list_returns_every_target_with_an_active_flag(client):
    portals = client.get("/api/portals").json()
    assert len(portals) == len(TARGETS) == 1645
    assert {p["company"] for p in portals if p["active"]} == set(DEFAULT_SYNC_COMPANIES)
    assert all(p["active"] == p["is_active"] for p in portals)


def test_toggle_starts_from_what_the_sync_walks(client, db):
    res = client.post("/api/portals/toggle", json={"company": "Google"}).json()
    assert "Google" not in res["active"] and len(res["active"]) == len(DEFAULT_SYNC_COMPANIES) - 1
    res = client.post("/api/portals/toggle", json={"companies": ["TCS"], "target_state": True}).json()
    assert "TCS" in res["active"]
    active = {p["company"] for p in client.get("/api/portals").json() if p["active"]}
    assert active == set(res["active"])
    assert client.post("/api/portals/toggle", json={}).status_code == 400


def test_bulk_and_presets(client, db):
    presets = {p["id"]: p for p in client.get("/api/portals/presets").json()["presets"]}
    assert set(presets) == {"india-gccs", "product-startups", "it-services", "bfsi"}
    assert presets["it-services"]["name"] == "IT services" and "TCS" in presets["it-services"]["companies"]
    assert all(BY_NAME[c]["domain"] in presets["bfsi"]["domains"] for c in presets["bfsi"]["companies"])

    gccs = presets["india-gccs"]["companies"]
    res = client.post("/api/portals/bulk", json={"companies": gccs + ["No Such Co"], "active": True}).json()
    assert res["updated"] == len(gccs) and res["unknown"] == ["No Such Co"]
    assert set(gccs) <= set(res["active"])

    everyone = [t["company"] for t in TARGETS]
    res = client.post("/api/portals/bulk", json={"companies": everyone, "active": False}).json()
    assert res["active"] == []
    assert json.loads(db.query(models.Settings).first().active_companies) == ["__NONE__"]
    assert not any(p["active"] for p in client.get("/api/portals").json())

    res = client.post("/api/portals/bulk", json={"companies": everyone, "active": True}).json()
    assert len(res["active"]) == 1645  # "all" is an explicit list, not the empty default
    assert client.post("/api/portals/bulk", json={"companies": "Google", "active": True}).status_code == 422
