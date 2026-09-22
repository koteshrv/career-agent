import uuid
import time
from typing import Dict, Any, Optional
from collections import deque
import asyncio

class TaskManager:
    def __init__(self, max_history=50):
        self.active_tasks: Dict[str, Dict[str, Any]] = {}
        self.completed_tasks = deque(maxlen=max_history)
        self.broadcast_callback = None

    def set_broadcast_callback(self, callback, loop):
        self.broadcast_callback = callback
        self.loop = loop

    def _broadcast(self, task: dict):
        if self.broadcast_callback and hasattr(self, 'loop') and self.loop.is_running():
            asyncio.run_coroutine_threadsafe(self.broadcast_callback(task), self.loop)

    def start_task(self, title: str, description: str = "", user_id: Optional[int] = None) -> str:
        task_id = str(uuid.uuid4())
        task = {
            "id": task_id,
            "user_id": user_id,
            "title": title,
            "description": description,
            "status": "RUNNING",
            "progress": 0,
            "started_at": time.time(),
            "completed_at": None,
            "error": None,
            "logs": [{"time": time.time(), "message": description}] if description else []
        }
        self.active_tasks[task_id] = task
        self._broadcast(task)
        return task_id

    def update_task(self, task_id: str, progress: int = None, description: str = None, log_entry: str = None):
        if task_id in self.active_tasks:
            task = self.active_tasks[task_id]
            if progress is not None:
                task["progress"] = progress
            if "logs" not in task:
                task["logs"] = []

            msg_to_log = log_entry or description
            if msg_to_log:
                # Only append if message is different from the latest log
                if not task["logs"] or task["logs"][-1].get("message") != msg_to_log:
                    task["logs"].append({"time": time.time(), "message": msg_to_log})
                    if len(task["logs"]) > 100:
                        task["logs"].pop(0)

            if description is not None:
                task["description"] = description

            self._broadcast(task)

    def complete_task(self, task_id: str, success: bool = True, error: str = None):
        if task_id in self.active_tasks:
            task = self.active_tasks.pop(task_id)
            task["status"] = "SUCCESS" if success else "FAILED"
            task["completed_at"] = time.time()
            if "logs" not in task:
                task["logs"] = []

            if error:
                task["error"] = error
                task["description"] = error
                task["logs"].append({"time": time.time(), "message": f"Error: {error}"})
            else:
                task["logs"].append({"time": time.time(), "message": "Completed successfully."})

            if len(task["logs"]) > 100:
                task["logs"].pop(0)

            self.completed_tasks.appendleft(task)
            self._broadcast(task)

    def cancel_task(self, task_id: str) -> bool:
        if not hasattr(self, 'cancelled_tasks'):
            self.cancelled_tasks = set()
        self.cancelled_tasks.add(task_id)

        if task_id in self.active_tasks:
            task = self.active_tasks.pop(task_id)
            task["status"] = "CANCELLED"
            task["completed_at"] = time.time()
            if "logs" not in task:
                task["logs"] = []
            task["description"] = "Stopped by user"
            task["logs"].append({"time": time.time(), "message": "Task stopped by user."})
            self.completed_tasks.appendleft(task)
            self._broadcast(task)
            return True
        return False

    def is_cancelled(self, task_id: str) -> bool:
        if not hasattr(self, 'cancelled_tasks'):
            self.cancelled_tasks = set()
        return task_id in self.cancelled_tasks

    def get_all_tasks(self, user_id: Optional[int] = None):
        """user_id=None returns every task, unfiltered — used only by trusted internal
        callers (there are none over the wire); the WS connection handler always passes
        the connecting user's own id."""
        tasks = list(self.active_tasks.values()) + list(self.completed_tasks)
        if user_id is None:
            return tasks
        return [t for t in tasks if t.get("user_id") == user_id]
        return list(self.active_tasks.values()) + list(self.completed_tasks)

task_manager = TaskManager()
