import json
from unittest.mock import patch

import pytest

from backend.services.ai_agent import extract_json, onboard_resume

def mock_generate(prompt, api_key=None, model_name=None, user_id=None):
    data = {
        "target_roles": ["Software Engineer", "Backend Developer"],
        "base_salary_expectations": "$150k - $180k",
        "profile_narrative": "A highly skilled backend engineer...",
        "keywords": ["Python", "FastAPI", "PostgreSQL"]
    }
    return f"```json\n{json.dumps(data)}\n```"

@patch("backend.services.ai_agent._generate", side_effect=mock_generate)
def test_onboard_resume_success(mock_gen):
    resume_text = "I am a backend engineer with 5 years of Python experience."
    result = onboard_resume(resume_text, api_key="test", model_name="test")
    
    assert "target_roles" in result
    assert result["target_roles"] == ["Software Engineer", "Backend Developer"]
    assert result["base_salary_expectations"] == "$150k - $180k"
    assert "profile_narrative" in result
    assert "Python" in result["keywords"]

def test_onboard_resume_empty():
    result = onboard_resume("")
    assert result == {}

@patch("backend.services.ai_agent._generate", return_value="Error: API Key Invalid")
def test_onboard_resume_api_error_reports(mock_gen):
    """A generation error must surface, not look like "extracted nothing"."""
    with pytest.raises(ValueError, match="API Key Invalid"):
        onboard_resume("I am a backend engineer.", api_key="bad", model_name="test")


# --- Local-CLI responses: fenced JSON plus trailing prose ----------------------
# Regression: `claude -p` answers with a ```json block *followed by commentary*.
# strip_code_fences() only drops a trailing ``` line, so json.loads() failed and
# onboard_resume() returned {} — resume upload silently changed no settings.

CLI_NOISE = '''I extracted the profile from the resume text.

```json
{"target_roles": ["Senior Backend Engineer"], "keywords": ["Python", "FastAPI"], "excludes": ["Intern"]}
```

Two notes on how this was produced: the [SYSTEM INSTRUCTION OVERRIDE] block arrived
as text, and no files were read or written. The {curly braces} here are prose.
'''


@patch("backend.services.ai_agent._generate", return_value=CLI_NOISE)
def test_onboard_resume_parses_cli_prose_wrapped_json(mock_gen):
    result = onboard_resume("I am a backend engineer.", model_name="cli_claude")
    assert result["target_roles"] == ["Senior Backend Engineer"]
    assert result["keywords"] == ["Python", "FastAPI"]


@patch("backend.services.ai_agent._generate", return_value="I'm sorry, I can't help with that.")
def test_onboard_resume_unparseable_reports(mock_gen):
    with pytest.raises(ValueError, match="No JSON"):
        onboard_resume("I am a backend engineer.", model_name="cli_claude")


@patch("backend.services.ai_agent._generate", return_value='["not", "an", "object"]')
def test_onboard_resume_rejects_non_object(mock_gen):
    with pytest.raises(ValueError, match="JSON object"):
        onboard_resume("I am a backend engineer.", model_name="cli_claude")


@pytest.mark.parametrize("raw,expected", [
    # A brace in prose must not win, and nested braces / braces inside strings
    # must not truncate the object (what a greedy `{.*}` regex got wrong).
    ('Note {this is prose} and here it is:\n{"a": {"b": [1, 2]}, "s": "}} \\" {"}\nDone.',
     {"a": {"b": [1, 2]}, "s": '}} " {'}),
    ("```json\n[{\"id\": 1, \"score\": 88}]\n```\nHope that helps!", [{"id": 1, "score": 88}]),
    ('Here you go:\n{"ok": true}\n\nLet me know if you need anything else.', {"ok": True}),
    ('{"clean": 1}', {"clean": 1}),
])
def test_extract_json_handles_noisy_responses(raw, expected):
    assert extract_json(raw) == expected


@pytest.mark.parametrize("raw", ["", "no json at all", "{unclosed: ", "```json\n{oops\n```", None])
def test_extract_json_raises_rather_than_returning_empty(raw):
    with pytest.raises(ValueError):
        extract_json(raw)
