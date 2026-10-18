import json
import pytest
from unittest.mock import patch, MagicMock
from backend.services.ai_agent import (
    _generate_cerebras,
    _generate,
    _route_generation,
    batch_evaluate_jobs,
)
from backend.database import models

def test_generate_cerebras_missing_key():
    res = _generate_cerebras("test prompt", "")
    assert "Error: Cerebras API key is not configured" in res

def test_generate_cerebras_success():
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "choices": [
            {
                "message": {
                    "role": "assistant",
                    "content": "Processed response from Cerebras"
                }
            }
        ]
    }
    with patch("httpx.Client.post", return_value=mock_resp):
        res = _generate_cerebras("Analyze this job", "csk-test-key-123", "llama3.1-8b")
        assert res == "Processed response from Cerebras"

def test_generate_cerebras_http_error():
    mock_resp = MagicMock()
    mock_resp.status_code = 429
    mock_resp.text = "Rate limit exceeded"
    with patch("httpx.Client.post", return_value=mock_resp):
        res = _generate_cerebras("Analyze this job", "csk-test-key-123", "llama3.1-8b")
        assert "Error: Cerebras API error (429)" in res

def test_route_generation_cerebras():
    mock_settings = MagicMock()
    mock_settings.cerebras_api_key = "csk-test-key"
    mock_settings.cerebras_model = "llama3.1-8b"
    with patch("backend.services.ai_agent._generate_cerebras", return_value="Routed output") as mock_gen:
        res = _route_generation("test prompt", "cerebras", mock_settings)
        assert res == "Routed output"
        mock_gen.assert_called_once_with("test prompt", "csk-test-key", "llama3.1-8b")

def test_batch_evaluate_jobs_with_cerebras():
    sample_eval = [
        {
            "id": 101,
            "match_score": 92,
            "match_reason": "Strong Python and FastAPI alignment.",
            "score_match": "A",
            "score_north_star": "A",
            "score_comp": "B",
            "score_culture": "A",
            "score_red_flags": "None",
            "legitimacy_tier": "verified",
            "yoe": "3+ years"
        }
    ]
    settings = MagicMock(ai_mode="cerebras", cerebras_api_key="csk-test-key", cerebras_model="llama3.1-8b")
    with patch("backend.services.ai_agent._generate_cerebras", return_value=f"```json\n{json.dumps(sample_eval)}\n```") as gen:
        results = batch_evaluate_jobs(
            jobs_data=[{"id": 101, "title": "Backend Engineer", "company": "Acme"}],
            resume_text="Senior Python Engineer with 5 years experience.",
            settings=settings,
        )
        assert gen.call_args.args[1:] == ("csk-test-key", "llama3.1-8b")  # scored on the chosen provider
        assert len(results) == 1
        assert results[0]["id"] == 101
        assert results[0]["match_score"] == 92

