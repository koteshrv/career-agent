from fastapi import FastAPI, Depends, HTTPException, BackgroundTasks, WebSocket, WebSocketDisconnect
from backend.services.tasks import task_manager
from backend.core.config import config
import asyncio
from contextlib import asynccontextmanager
from collections import deque
import json
from starlette.middleware.base import BaseHTTPMiddleware
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session
import logging
import logging.handlers

# Enterprise Grade Logging Setup
_raw_level = config["log_level"].upper()
_log_level = logging.DEBUG if _raw_level in ("DEBUG", "VERBOSE") else logging.INFO

root_logger = logging.getLogger()
root_logger.setLevel(_log_level)
root_logger.handlers = []

log_format = '%(asctime)s | %(levelname)-8s | [%(name)s:%(lineno)d] | %(message)s'
formatter = logging.Formatter(log_format)

console_handler = logging.StreamHandler()
console_handler.setFormatter(formatter)
root_logger.addHandler(console_handler)

import os
os.makedirs(".data", exist_ok=True)  # a fresh checkout has no .data/ yet
file_handler = logging.handlers.RotatingFileHandler('.data/backend.log', maxBytes=10*1024*1024, backupCount=5)
file_handler.setFormatter(formatter)
root_logger.addHandler(file_handler)

if _log_level == logging.DEBUG:
    logging.getLogger("httpx").setLevel(logging.INFO)
    logging.getLogger("google_genai").setLevel(logging.INFO)
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)

from backend.database import models
from backend.database import schemas
from backend.database import crud
from backend.services import scheduler
from backend.core import auth
from backend.services import notifications
from backend.database.database import engine, get_db, SessionLocal
from backend.services.api_engine import run_api_sync, evaluate_new_jobs

logger = logging.getLogger(__name__)


class ConnectionManager:
    """Manages active WebSockets and a bounded log buffer for the single-user UI."""
    def __init__(self):
        self.active_connections = []
        self.log_buffer = deque(maxlen=10000)

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

        import json
        tasks = task_manager.get_all_tasks()
        if tasks:
            await websocket.send_text(json.dumps({"type": "TASK_SYNC", "tasks": tasks}))

        if self.log_buffer:
            await websocket.send_text("\n".join(self.log_buffer))

    def disconnect(self, websocket: WebSocket):
        self.active_connections = [ws for ws in self.active_connections if ws != websocket]

    async def broadcast(self, message: str):
        self.log_buffer.append(message)
        for ws in list(self.active_connections):
            try:
                await ws.send_text(message)
            except Exception:
                self.disconnect(ws)


manager = ConnectionManager()

async def _broadcast_task(task: dict):
    import json
    await manager.broadcast(json.dumps({"type": "TASK_UPDATE", "task": task}))


class WebSocketLogHandler(logging.Handler):
    def __init__(self, manager: ConnectionManager, loop: asyncio.AbstractEventLoop):
        super().__init__()
        self.manager = manager
        self.loop = loop
        self.formatter = logging.Formatter('%(asctime)s - %(levelname)s - %(name)s - %(message)s')

    def emit(self, record):
        try:
            msg = self.format(record)
            if self.loop.is_running():
                asyncio.run_coroutine_threadsafe(self.manager.broadcast(msg), self.loop)
        except Exception:
            pass


class RunLogCaptureHandler(logging.Handler):
    def __init__(self):
        super().__init__()
        self.logs = []
        self.formatter = logging.Formatter('%(asctime)s - %(levelname)s - %(name)s - %(message)s')

    def emit(self, record):
        try:
            self.logs.append(self.format(record))
        except Exception:
            pass


models.Base.metadata.create_all(bind=engine)
from backend.database.database import ensure_db_schema
ensure_db_schema()

@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        with SessionLocal() as db:
            settings = crud.get_settings(db)
            is_debug = getattr(settings, "debug_logging_enabled", False)
        logging.getLogger().setLevel(logging.DEBUG if is_debug else logging.INFO)

        loop = asyncio.get_running_loop()
        task_manager.set_broadcast_callback(_broadcast_task, loop)
        ws_handler = WebSocketLogHandler(manager, loop)
        ws_handler.setLevel(logging.DEBUG if is_debug else logging.INFO)
        logging.getLogger().addHandler(ws_handler)
    except Exception as e:
        logger.error(f"Failed to attach WS logger: {e}")

    try:
        with SessionLocal() as db:
            n = crud.fail_orphaned_running_logs(db)
            if n:
                logger.info(f"Marked {n} orphaned RUNNING log(s) as FAILED.")
    except Exception as e:
        logger.error(f"Failed to clean orphaned logs: {e}")

    try:
        scheduler.start()
    except Exception as e:
        logger.error(f"Failed to start scheduler: {e}")

    try:
        import threading
        from backend.services.geo_service import seed_geo_database
        threading.Thread(target=seed_geo_database, daemon=True).start()
    except Exception as e:
        logger.warning(f"Failed to initialize geo database background worker: {e}")

    yield

    if scheduler.scheduler.running:
        scheduler.scheduler.shutdown(wait=False)

app = FastAPI(title="Job Scraper ATS API", lifespan=lifespan)

@app.get("/healthz")
def health_check():
    return {"status": "ok"}

PUBLIC_PATHS = {"/api/login", "/healthz", "/api/logo"}

class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if request.method == "OPTIONS" or not path.startswith("/api") or path in PUBLIC_PATHS:
            return await call_next(request)
        authz = request.headers.get("Authorization", "")
        token = authz[7:] if authz.startswith("Bearer ") else ""
        payload = auth.decode_token(token)
        if not payload:
            return JSONResponse(status_code=401, content={"detail": "Not authenticated"})
        request.state.user_id = payload.get("uid", 1)
        request.state.username = payload.get("u", auth.APP_USERNAME)
        request.state.role = payload.get("role", "ADMIN")
        return await call_next(request)

app.add_middleware(AuthMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.post("/api/login")
def login(creds: schemas.LoginRequest):
    if not auth.check_credentials(creds.username, creds.password):
        raise HTTPException(status_code=401, detail="Invalid username or password")
    return {"token": auth.create_token()}

def bg_scrape_task():
    db = SessionLocal()
    capture_handler = RunLogCaptureHandler()
    capture_handler.setLevel(logging.INFO)
    logging.getLogger().addHandler(capture_handler)
    try:
        log = crud.create_sync_log(db, schemas.SyncLogBase(jobs_found=0, status="RUNNING", trigger_source="MANUAL"))
        try:
            deleted_logs = crud.delete_old_sync_logs(db, 14)
            if deleted_logs > 0:
                logger.info(f"Cleaned up {deleted_logs} old scraper logs.")

            new_jobs, company_logs = run_api_sync(db)

            logger.info(f"Background API sync completed successfully. Found {len(new_jobs)} new jobs.")
            raw_logs_str = "\n".join(capture_handler.logs)
            crud.update_scraper_log(db, log.id, jobs_found=len(new_jobs), status="SUCCESS", detailed_logs=json.dumps(company_logs), raw_logs=raw_logs_str)
            notifications.notify_broken_targets(db)

            # Send Telegram Success Notification
            from backend.services.notifications import send_telegram_message
            send_telegram_message(db, f"✅ Scrape completed successfully. Found {len(new_jobs)} new jobs.")

            evaluate_new_jobs(db, new_jobs)

        except Exception as e:
            raw_logs_str = "\n".join(capture_handler.logs)
            crud.update_scraper_log(db, log.id, status="FAILED", error_message=str(e), raw_logs=raw_logs_str)
            logger.error(f"Background API sync failed: {e}")
            notifications.notify_sync_run_failed(db, str(e), "MANUAL")
    finally:
        logging.getLogger().removeHandler(capture_handler)
        db.close()

@app.post("/api/run-sync")
def trigger_api_sync(background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: auth.CurrentUser = Depends(auth.get_current_user)):
    if crud.has_running_sync(db):
        raise HTTPException(status_code=409, detail="A scrape is already running.")
    background_tasks.add_task(bg_scrape_task)
    return {"message": "Scraper started in background"}

@app.websocket("/api/ws/logs")
async def websocket_logs(websocket: WebSocket, token: str = ""):
    payload = auth.decode_token(token)
    if not payload:
        await websocket.close(code=4401)
        return
    await manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)

# Include Modular Routers
from backend.routers import onboarding, jobs, settings, generation, playbooks, history, resumes, extension, knowledge, portals
app.include_router(jobs.router)
app.include_router(settings.router)
app.include_router(portals.router)
app.include_router(generation.router)
app.include_router(playbooks.router)
app.include_router(history.router)
app.include_router(resumes.router)
app.include_router(extension.router)
app.include_router(onboarding.router)
app.include_router(knowledge.router)
from backend.routers import ai_extension
app.include_router(ai_extension.router)
from backend.routers import health
app.include_router(health.router)
from backend.routers import crowdsourcing as crowdsourcing_router
app.include_router(crowdsourcing_router.router)
from backend.routers import followups
app.include_router(followups.router)
from backend.routers import logo
app.include_router(logo.router)
from backend.routers import index_api
app.include_router(index_api.router)

@app.post("/api/tasks/{task_id}/cancel")
def cancel_task_endpoint(task_id: str):
    success = task_manager.cancel_task(task_id)
    return {"status": "cancelled" if success else "not_found", "task_id": task_id}


# ── Web UI (selfhosted build of web/, copied to backend/static at image build) ──
# The auth middleware above only guards /api/*, so static pages are public and
# the SPA handles its own sign-in. No static dir (plain dev checkout) → no-op.
import os
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

_STATIC_DIR = os.path.realpath(os.path.join(os.path.dirname(__file__), "static"))


def mount_spa(app: FastAPI, static_dir: str) -> None:
    """Serve the built SPA with an index.html fallback. Registered last, after
    every API router; an unknown /api/* path is a JSON 404, never the SPA's HTML."""
    if not os.path.isfile(os.path.join(static_dir, "index.html")):
        return
    assets = os.path.join(static_dir, "assets")
    if os.path.isdir(assets):
        app.mount("/assets", StaticFiles(directory=assets), name="spa-assets")

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    def api_not_found(path: str):
        return JSONResponse(status_code=404, content={"detail": f"Not Found: /api/{path}"})

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        candidate = os.path.realpath(os.path.join(static_dir, path))
        if path and candidate.startswith(static_dir + os.sep) and os.path.isfile(candidate):
            return FileResponse(candidate)
        return FileResponse(os.path.join(static_dir, "index.html"))


mount_spa(app, _STATIC_DIR)
