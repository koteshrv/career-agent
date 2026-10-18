"""ai_mode routing: one configured provider, no silent fallback, Ollama over HTTP,
and logs that never carry resume text at INFO. Nothing real is called."""
import io
import json
import logging
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend.services import ai_agent


def _settings(**kw):
    base = dict(ai_mode=None, gemini_api_key=None, gemini_model=None, cerebras_api_key=None,
                cerebras_model=None, ollama_url=None, ollama_model=None)
    return SimpleNamespace(**{**base, **kw})


# ── No silent fallback ───────────────────────────────────────────────────────

@pytest.mark.parametrize("mode,extra,needle", [
    ("gemini", {}, "AI mode 'gemini' (Google Gemini) needs a Gemini API key"),
    ("cerebras", {"gemini_api_key": "k"}, "AI mode 'cerebras' needs a Cerebras API key"),
    ("cli_claude", {"gemini_api_key": "k"}, "AI mode 'cli_claude' needs the 'claude' CLI, but it is not on PATH"),
    ("", {"gemini_api_key": "k"}, "Choose an AI provider"),
    ("openai", {"gemini_api_key": "k"}, "AI mode 'openai' is not supported"),
])
def test_unusable_mode_fails_clearly_without_trying_anything_else(mode, extra, needle):
    with patch("shutil.which", return_value=None), \
         patch.object(ai_agent.subprocess, "run") as run, \
         patch.object(ai_agent, "_generate_gemini") as gemini, \
         patch.object(ai_agent, "_generate_cerebras") as cerebras:
        out = ai_agent._route_generation("prompt", mode, _settings(ai_mode=mode, **extra))
    assert out.startswith("Error: ") and needle in out, out
    run.assert_not_called(); gemini.assert_not_called(); cerebras.assert_not_called()


def test_cli_mode_runs_only_that_cli():
    with patch("shutil.which", side_effect=lambda n: f"/usr/bin/{n}"), \
         patch.object(ai_agent, "_generate_cli", return_value="answer") as cli, \
         patch.object(ai_agent, "_generate_gemini") as gemini:
        assert ai_agent._route_generation("p", "cli_codex", _settings(gemini_api_key="k")) == "answer"
    cli.assert_called_once_with("p", "codex")
    gemini.assert_not_called()


def test_agy_uses_the_binary_on_path_not_a_hardcoded_home_path():
    seen = {}
    with patch("shutil.which", side_effect=lambda n: {"agy": "/opt/agy/bin/agy", "bwrap": "/usr/bin/bwrap"}.get(n)), \
         patch.object(ai_agent.subprocess, "run", side_effect=lambda cmd, **kw: seen.setdefault("cmd", cmd) and
                      SimpleNamespace(returncode=0, stdout="ok", stderr="")):
        assert ai_agent._generate_cli("p", "agy") == "ok"
    assert "/opt/agy/bin/agy" in seen["cmd"] and not any(".gemini/bin/agy" in a for a in seen["cmd"])


def test_scoring_uses_the_configured_provider():
    s = _settings(ai_mode="ollama", gemini_api_key="k", ollama_url="http://ollama.test:11434", ollama_model="qwen2")
    reply = json.dumps([{"id": 1, "match_score": 80}])
    with patch.object(ai_agent, "ai_config_problem", return_value=None), \
         patch.object(ai_agent, "_generate_ollama", return_value=reply) as ollama, \
         patch.object(ai_agent, "_generate_gemini") as gemini:
        assert ai_agent.batch_evaluate_jobs([{"id": 1, "title": "Eng"}], "resume", s) == [{"id": 1, "match_score": 80}]
    assert ollama.call_args.args[1:] == ("http://ollama.test:11434", "qwen2")
    gemini.assert_not_called()


def test_resume_upload_without_provider_is_a_400(tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from backend.database import models
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend.core import auth
    from backend.database.database import get_db
    from backend.routers import resumes

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    models.Base.metadata.create_all(bind=engine)
    db_session = sessionmaker(bind=engine)()
    monkeypatch.setattr(ai_agent, "RESUMES_DIR", tmp_path)
    app = FastAPI()
    app.include_router(resumes.router)
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[auth.get_current_user] = lambda: None
    with patch.object(ai_agent, "_route_generation") as gen:
        res = TestClient(app).post("/api/resumes/upload", files={"file": ("cv.md", io.BytesIO(b"# Jane"), "text/markdown")})
    assert res.status_code == 400 and res.json()["detail"].startswith("Choose an AI provider first")
    gen.assert_not_called()
    assert list(tmp_path.iterdir()) == []  # nothing saved


# ── Ollama over its HTTP API ─────────────────────────────────────────────────

@pytest.fixture
def ollama_server():
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, body):
            data = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            seen.append(("GET", self.path, None))
            self._send({"models": []})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append(("POST", self.path, body))
            self._send({"response": " Hello from llama \n", "done": True})

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", seen
    server.shutdown()


def test_ollama_mode_calls_the_ollama_api(ollama_server):
    url, seen = ollama_server
    s = _settings(ai_mode="ollama", ollama_url=url + "/", ollama_model="qwen2.5:7b")
    assert ai_agent.ai_config_problem(s) is None
    assert ai_agent._route_generation("Say hi", "ollama", s) == "Hello from llama"
    post = next(b for m, p, b in seen if m == "POST")
    assert (post["model"], post["prompt"], post["stream"]) == ("qwen2.5:7b", "Say hi", False)
    assert [p for m, p, _ in seen] == ["/api/tags", "/api/tags", "/api/generate"]


def test_ollama_down_is_reported_with_its_url():
    s = _settings(ai_mode="ollama", ollama_url="http://127.0.0.1:9")
    assert ai_agent.ai_config_problem(s) == "Ollama not reachable at http://127.0.0.1:9"
    assert ai_agent._route_generation("p", "ollama", s) == "Error: Ollama not reachable at http://127.0.0.1:9"


def test_ollama_default_url():
    assert ai_agent._ollama_url(_settings()) == "http://localhost:11434"


# ── Privacy in logs ──────────────────────────────────────────────────────────

RESUME = "Jane Doe · jane.doe@example.com · +91 98765 43210 · Led payments 2019-2023"


def test_info_logs_carry_only_sizes_and_debug_is_redacted(caplog):
    s = _settings(ai_mode="cerebras", cerebras_api_key="k")
    with patch.object(ai_agent, "_generate_cerebras", return_value=f"Cover letter for {RESUME}"):
        with caplog.at_level(logging.INFO, logger=ai_agent.logger.name):
            ai_agent._route_generation(f"Resume:\n{RESUME}", "cerebras", s)
        info = "\n".join(r.getMessage() for r in caplog.records)
        assert "Jane" not in info and "@" not in info and "98765" not in info
        assert "[AI:cerebras] ok" in info and "chars" in info

        caplog.clear()
        with caplog.at_level(logging.DEBUG, logger=ai_agent.logger.name):
            ai_agent._route_generation(f"Resume:\n{RESUME}", "cerebras", s)
        debug = "\n".join(r.getMessage() for r in caplog.records if r.levelno == logging.DEBUG)
        assert "Jane Doe" in debug and "2019-2023" in debug  # full text, minus contact details
        assert "jane.doe@example.com" not in debug and "98765 43210" not in debug
        assert "[email]" in debug and "[phone]" in debug
