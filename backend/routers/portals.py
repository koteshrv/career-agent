import json
import asyncio
from typing import List, Dict, Any
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from sqlalchemy.orm import Session

from backend.database.database import get_db, SessionLocal
from backend.database import models
from backend.core.auth import get_current_user
from pydantic import BaseModel
from backend.services.common import effective_active_companies, load_targets
from backend.services.tasks import task_manager
import subprocess
import threading

router = APIRouter(prefix="/api/portals", tags=["portals"])

# Presets for bulk selection, built from providers.json's `domain` field.
PORTAL_PRESETS = (
    ("india-gccs", "India GCCs", ("big-tech", "semiconductor")),
    ("product-startups", "Product & startups",
     ("enterprise-saas", "fintech-payments", "ecommerce-retail", "startup", "dev-tools-infra", "crypto-web3", "tech")),
    ("it-services", "IT services", ("it-services", "consulting")),
    ("bfsi", "BFSI", ("banking-finance", "fintech-payments")),
)


@router.get("")
def list_portals(db: Session = Depends(get_db), user = Depends(get_current_user)):
    """Every providers.json target with `active` = whether a normal sync walks it
    (the explicit selection, or the curated first-sync default when none)."""
    targets = load_targets()
    active = set(effective_active_companies(db, targets))

    health_records = db.query(models.ProviderHealth).all()
    health_map = {h.company: {"status": h.status, "message": h.message, "last_checked": h.last_checked.isoformat() if h.last_checked else None} for h in health_records}

    portals = []
    for t in targets:
        company = t.get("company")
        if not company:
            continue
        health = health_map.get(company, {"status": "UNKNOWN", "message": None, "last_checked": None})
        portals.append({
            "company": company,
            "provider": t.get("provider") or "unknown",
            "domain": t.get("domain") or "unknown",
            "active": company in active,
            "is_active": company in active,  # legacy name, same value
            "health_status": health["status"],
            "health_message": health["message"],
            "last_checked": health["last_checked"]
        })

    return portals


def _apply_selection(db: Session, companies: List[str], state) -> List[str]:
    """Set (True/False) or flip (None) `companies` in the active selection, starting
    from what the sync currently walks. Saves an explicit list ("__NONE__" when
    empty) and returns the new active list in providers.json order."""
    targets = load_targets()
    known = [t.get("company") for t in targets if t.get("company")]
    active = set(effective_active_companies(db, targets))
    for c in companies:
        if state is True or (state is None and c not in active):
            active.add(c)
        else:
            active.discard(c)
    ordered = [c for c in known if c in active]

    settings = db.query(models.Settings).first()
    if not settings:
        settings = models.Settings()
        db.add(settings)
    settings.active_companies = json.dumps(ordered or ["__NONE__"])
    db.commit()
    return ordered


@router.post("/toggle")
def toggle_portal(payload: Dict[str, Any], db: Session = Depends(get_db), user = Depends(get_current_user)):
    companies = payload.get("companies")
    if not companies and payload.get("company"):
        companies = [payload.get("company")]
    if not companies or not isinstance(companies, list):
        raise HTTPException(status_code=400, detail="Missing company or companies")
    state = payload.get("target_state")
    if state is not None and not isinstance(state, bool):
        raise HTTPException(status_code=400, detail="target_state must be true, false or omitted")
    return {"status": "success", "active": _apply_selection(db, companies, state)}


class BulkSelection(BaseModel):
    companies: List[str]
    active: bool


@router.post("/bulk")
def bulk_select(req: BulkSelection, db: Session = Depends(get_db), user = Depends(get_current_user)):
    """Turn many companies on or off at once (e.g. a preset's `companies`)."""
    known = {t.get("company") for t in load_targets()}
    companies = [c for c in dict.fromkeys(req.companies) if c in known]
    active = _apply_selection(db, companies, req.active)
    return {"status": "success", "updated": len(companies),
            "unknown": [c for c in req.companies if c not in known], "active": active}


@router.get("/presets")
def list_presets(user = Depends(get_current_user)):
    targets = load_targets()
    return {"presets": [
        {"id": pid, "name": name, "domains": list(domains),
         "companies": [t["company"] for t in targets if t.get("company") and t.get("domain") in domains]}
        for pid, name, domains in PORTAL_PRESETS
    ]}


def _run_node_script(cmd, timeout=300, prefix=""):
    import subprocess, threading, logging
    logger = logging.getLogger("backend.routers.portals")
    
    logger.info(f"[{prefix}] Running Node scraper...")
    process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    
    stdout_chunks = []
    
    def stream_stderr():
        for line in iter(process.stderr.readline, ''):
            if line:
                logger.info(f"[{prefix}] {line.strip()}")
                
    def stream_stdout():
        for line in iter(process.stdout.readline, ''):
            if line:
                stdout_chunks.append(line)
                
    t_err = threading.Thread(target=stream_stderr)
    t_err.daemon = True
    t_err.start()
    
    t_out = threading.Thread(target=stream_stdout)
    t_out.daemon = True
    t_out.start()
    
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
        raise
        
    t_err.join()
    t_out.join()
    
    return process.returncode, "".join(stdout_chunks)

def run_health_check_task(task_id: str):
    import logging
    logger = logging.getLogger(__name__)
    logger.info(f"Starting health check task {task_id}")
    db = SessionLocal()
    try:
        targets = load_targets()
        active_companies = set(effective_active_companies(db, targets))
        targets = [t for t in targets if t.get("company") in active_companies]

        total = len(targets)
        for idx, target in enumerate(targets):
            company = target.get("company")
            if not company:
                continue
            
            task_manager.update_task(task_id, description=f"Checking {company}...", progress=int((idx / total) * 100))
            
            payload = dict(target)
            payload["keywords"] = []
            payload["name"] = company
            if not payload.get("careers_url") and payload.get("url"):
                payload["careers_url"] = payload["url"]

            status = "ERROR"
            message = None
            
            try:
                cmd = ["node", "sources/bridge.mjs", json.dumps(payload)]
                returncode, stdout_data = _run_node_script(cmd, timeout=300, prefix=company)
                
                if returncode != 0:
                    message = f"Bridge script crashed with code {returncode}"
                    logger.error(f"[{company}] " + message)
                else:
                    data = json.loads(stdout_data)
                    if "error" in data:
                        logger.error(f"[{company}] Scraper returned error: {data['error']}")
                        message = data["error"]
                    else:
                        logger.info(f"[{company}] Successfully scraped {len(data.get('jobs', []))} jobs.")
                        raw_jobs = data.get("jobs", [])
                        if raw_jobs:
                            from backend.services.crowdsourcing import push_raw_jobs_async
                            push_raw_jobs_async(company, raw_jobs)
                        raw_count = data.get("raw_network_count", len(raw_jobs))
                        if raw_count > 0:
                            status = "LIVE"
                        else:
                            status = "EMPTY"
            except subprocess.TimeoutExpired:
                message = "Timed out after 300s"
            except Exception as e:
                message = str(e)
                
            health = db.query(models.ProviderHealth).filter(models.ProviderHealth.company == company).first()
            if not health:
                health = models.ProviderHealth(company=company)
                db.add(health)
                
            health.status = status
            health.message = message
            health.last_checked = datetime.now()
            db.commit()
            
        task_manager.update_task(task_id, description="Health check complete.", progress=100)
        task_manager.complete_task(task_id, success=True)
    except Exception as e:
        logger.error(f"Health check task failed: {e}", exc_info=True)
        task_manager.complete_task(task_id, success=False, error=str(e))
    finally:
        db.close()

@router.post("/health")
def trigger_health_check(background_tasks: BackgroundTasks, db: Session = Depends(get_db), user = Depends(get_current_user)):
    task_id = task_manager.start_task("Portal Health Check", "Starting background health scan...")
    background_tasks.add_task(run_health_check_task, task_id)
    return {"task_id": task_id}
