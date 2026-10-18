"""/api/history timestamps carry their UTC offset, so the UI can show local time."""
from datetime import datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core import auth
from backend.database import crud, models, schemas
from backend.database.database import get_db


def test_history_returns_utc_iso_timestamps():
    from backend.routers import history
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine)()
    db.add(models.SyncLog(jobs_found=3, status="SUCCESS", timestamp=datetime(2026, 10, 18, 6, 30),
                          detailed_logs='[{"company": "Acme", "status": "SUCCESS", "jobs_found": 3}]'))
    crud.create_sync_log(db, schemas.SyncLogBase(jobs_found=0, status="RUNNING"))  # server_default now()
    db.commit()

    app = FastAPI()
    app.include_router(history.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[auth.get_current_user] = lambda: None
    client = TestClient(app)

    stamps = [row["timestamp"] for row in client.get("/api/history").json()]
    assert "2026-10-18T06:30:00Z" in stamps
    assert all(s.endswith("Z") or s.endswith("+00:00") for s in stamps), stamps
    for s in stamps:
        assert datetime.fromisoformat(s.replace("Z", "+00:00")).tzinfo is not None

    target = client.get("/api/companies/health").json()["targets"][0]
    assert target["last_success_at"] in ("2026-10-18T06:30:00Z", "2026-10-18T06:30:00+00:00")
