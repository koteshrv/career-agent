import json
import asyncio
from typing import List, Dict, Any
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from sqlalchemy.orm import Session

from backend.database.database import get_db, SessionLocal
from backend.database import models
from backend.core.auth import get_current_user
from backend.services.common import get_active_companies, load_targets
from backend.services.tasks import task_manager
import subprocess
import threading

router = APIRouter(prefix="/api/portals", tags=["portals"])

@router.get("")
def list_portals(db: Session = Depends(get_db), user: models.User = Depends(get_current_user)):
    targets = load_targets()
    active = get_active_companies(db, user.id)
    
    health_records = db.query(models.ProviderHealth).all()
    health_map = {h.company: {"status": h.status, "message": h.message, "last_checked": h.last_checked.isoformat() if h.last_checked else None} for h in health_records}
    
    portals = []
    for t in targets:
        company = t.get("company")
        if not company: continue
        health = health_map.get(company, {"status": "UNKNOWN", "message": None, "last_checked": None})
        portals.append({
            "company": company,
            "provider": t.get("provider", "unknown"),
            "domain": t.get("domain", "unknown"),
            "is_active": (len(active) == 0) or (company in active),  # empty means all active
            "health_status": health["status"],
            "health_message": health["message"],
            "last_checked": health["last_checked"]
        })
        
    return portals

@router.post("/toggle")
def toggle_portal(payload: Dict[str, Any], db: Session = Depends(get_db), user: models.User = Depends(get_current_user)):
    # Support either single 'company' or multiple 'companies' and 'target_state' (bool)
    companies = payload.get("companies")
    if not companies and payload.get("company"):
        companies = [payload.get("company")]
    if not companies:
        raise HTTPException(status_code=400, detail="Missing company or companies")
        
    settings = db.query(models.Settings).filter(models.Settings.user_id == user.id).first()
    if not settings:
        settings = models.Settings(user_id=user.id, active_companies="[]")
        db.add(settings)
        db.commit()
        
    active = get_active_companies(db, user.id)
    targets = load_targets()
    all_companies = [t.get("company") for t in targets if t.get("company")]
    
    if len(active) == 0:
        active = all_companies.copy()
    elif "__NONE__" in active:
        active = []
        
    target_state = payload.get("target_state")
    
    for c in companies:
        if target_state is True:
            if c not in active:
                active.append(c)
        elif target_state is False:
            if c in active:
                active.remove(c)
        else:
            if c in active:
                active.remove(c)
            else:
                active.append(c)
                
    if set(active) == set(all_companies):
        active = []
        return_active = all_companies
    elif len(active) == 0:
        active = ["__NONE__"]
        return_active = []
    else:
        return_active = active
        
    settings.active_companies = json.dumps(active)
    db.commit()
    
    # Return updated statuses
    return {"status": "success", "active": return_active}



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

def run_health_check_task(task_id: str, user_id: int):
    import logging
    logger = logging.getLogger(__name__)
    logger.info(f"Starting health check task {task_id} for user {user_id}")
    db = SessionLocal()
    try:
        targets = load_targets()
        active_companies = get_active_companies(db, user_id)
        if active_companies:
            targets = [t for t in targets if t.get("company") in active_companies]

        total = len(targets)
        for idx, target in enumerate(targets):
            company = target.get("company")
            if not company: continue
            
            task_manager.update_task(task_id, description=f"Checking {company}...", progress=int((idx / total) * 100))
            
            payload = dict(target)
            payload["keywords"] = []
            payload["name"] = company  # required by some providers (e.g. successfactors)
            
            status = "ERROR"
            message = None
            
            try:
                cmd = ["node", "sources/bridge.mjs", json.dumps(payload)]
                returncode, stdout_data = _run_node_script(cmd, timeout=300, prefix=company)
                returncode, stdout_data = _run_node_script(cmd, timeout=60, prefix=company)
                
                if returncode != 0:
                    message = f"Bridge script crashed with code {returncode}"
                    logger.error(f"[{company}] " + message)
                else:
                    data = json.loads(stdout_data)
                    if "error" in data:
                        logger.error(f"[{company}] Scraper returned error: {data['error']}")
                    else:
                        logger.info(f"[{company}] Successfully scraped {len(data.get('jobs', []))} jobs.")
                        # Background Push/Pull to Crowdsource API
                        raw_jobs = data.get("jobs", [])
                        if raw_jobs:
                            import threading
                            from backend.services.crowdsourcing import sync_company_crowdsource
                            threading.Thread(
                                target=sync_company_crowdsource, 
                                args=(user_id, company, raw_jobs), 
                                daemon=True
                            ).start()
                    if "error" in data:
                        message = data["error"]
                    else:
                        jobs = data.get("jobs", [])
                        raw_count = data.get("raw_network_count", len(jobs))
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
def trigger_health_check(background_tasks: BackgroundTasks, db: Session = Depends(get_db), user: models.User = Depends(get_current_user)):
    task_id = task_manager.start_task("Portal Health Check", "Starting background health scan...", user_id=user.id)
    background_tasks.add_task(run_health_check_task, task_id, user.id)
    return {"task_id": task_id}
