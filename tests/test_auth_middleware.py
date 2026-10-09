"""End-to-end tests for AuthMiddleware + auth.get_current_user — the request
path every /api route depends on. Regression tests for the bug where the
middleware set username/role on request.state but never user_id, making
get_current_user 401 every authenticated request."""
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
    """TestClient with an in-memory DB override; lifespan deliberately not run."""
    # StaticPool: TestClient serves requests on a worker thread, and a plain
    # :memory: engine would hand that thread a fresh, empty database.
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    models.Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)

    def override_get_db():
        session = Session()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.clear()
        engine.dispose()


def test_healthz_is_public(client):
    assert client.get("/healthz").status_code == 200


def test_api_route_rejects_missing_token(client):
    assert client.get("/api/settings").status_code == 401


def test_api_route_rejects_garbage_token(client):
    r = client.get("/api/settings", headers={"Authorization": "Bearer nonsense"})
    assert r.status_code == 401


def test_api_route_accepts_valid_token(client):
    token = auth.create_token()
    r = client.get("/api/settings", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200


def test_get_current_user_populated_from_token_state(client):
    """The dependency must resolve from what the middleware actually sets."""
    token = auth.create_token()
    r = client.get("/api/history", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
