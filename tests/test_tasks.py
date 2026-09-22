"""Tests for TaskManager in single-user architecture."""
from backend.services.tasks import TaskManager


def test_start_and_get_all_tasks():
    tm = TaskManager()
    t1 = tm.start_task("API Sync Run")
    t2 = tm.start_task("Crowdsource Push")
    tasks = tm.get_all_tasks()
    assert len(tasks) == 2
    task_ids = [t["id"] for t in tasks]
    assert t1 in task_ids
    assert t2 in task_ids


def test_update_task():
    tm = TaskManager()
    t1 = tm.start_task("Scrape Run")
    tm.update_task(t1, progress=50, description="Halfway done")
    task = tm.active_tasks[t1]
    assert task["progress"] == 50
    assert task["description"] == "Halfway done"


def test_complete_task():
    tm = TaskManager()
    t1 = tm.start_task("Scrape Run")
    tm.complete_task(t1, success=True)
    assert t1 not in tm.active_tasks
    completed = tm.get_all_tasks()
    assert any(t["id"] == t1 and t["status"] == "SUCCESS" for t in completed)
