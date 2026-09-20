from backend.database import models, crud, schemas
from backend.database.database import SessionLocal, Base
from backend.services import ai_agent, api_engine, notifications, tasks
from backend.services.tasks import task_manager
from backend.core import health_manager

# Backwards-compatibility aliases for legacy tests
api_engine = api_engine
ai_agent = ai_agent
rag_engine = ai_agent

