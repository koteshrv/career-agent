"""Regression tests for the single-user application-material pipeline.

These cover the leftovers of the multi-user -> single-user conversion that unit
tests on pure helpers could not catch: the resume helpers' signatures, the
Settings singleton lookup, and prompt placeholders vs. the kwargs actually
passed to ``str.format``.
"""
import ast
import asyncio
import json
import string
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.database import models
from backend.services import ai_agent

PROMPTS = Path(__file__).resolve().parent.parent / "prompts"

# Template variable in ai_agent.generate_application_materials -> prompt file it holds.
FORMATTED_PROMPTS = {
    "prompt_template": "apply_legacy.md",
    "reviewer_template": "review.md",
    "fix_template": "fix.md",
}


def _prompt_fields(name: str) -> set:
    text = (PROMPTS / name).read_text()
    return {f for _, f, _, _ in string.Formatter().parse(text) if f}


def _format_kwargs() -> dict:
    """{template var: kwargs passed to its .format()} read out of ai_agent.py."""
    tree = ast.parse(Path(ai_agent.__file__).read_text())
    found = {}
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "format"
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id in FORMATTED_PROMPTS
        ):
            found[node.func.value.id] = {kw.arg for kw in node.keywords if kw.arg}
    return found


@pytest.mark.parametrize("var,prompt", sorted(FORMATTED_PROMPTS.items()))
def test_prompt_placeholders_are_all_passed(var, prompt):
    """Every {placeholder} in a prompt must be supplied, or .format() raises KeyError."""
    kwargs = _format_kwargs()
    assert var in kwargs, f"no {var}.format(...) call found in ai_agent.py"
    missing = _prompt_fields(prompt) - kwargs[var]
    assert not missing, f"{prompt} placeholders never passed: {sorted(missing)}"


@pytest.mark.parametrize("var,prompt", sorted(FORMATTED_PROMPTS.items()))
def test_no_dead_format_kwargs(var, prompt):
    """A kwarg with no placeholder means the instruction never reaches the model."""
    kwargs = _format_kwargs()
    unused = kwargs[var] - _prompt_fields(prompt)
    assert not unused, f"{prompt} never uses: {sorted(unused)}"


@pytest.fixture
def resumes_dir(tmp_path, monkeypatch):
    d = tmp_path / "resumes"
    d.mkdir()
    monkeypatch.setattr(ai_agent, "RESUMES_DIR", d)
    return d


def test_resume_helpers_are_single_user(resumes_dir):
    assert ai_agent.list_resumes() == []
    (resumes_dir / "cv.tex").write_text(r"\documentclass{article}\begin{document}hi\end{document}")
    (resumes_dir / "notes.docx").write_text("ignored")

    assert ai_agent.list_resumes() == ["cv.tex"]
    assert ai_agent._resumes_dir() == resumes_dir
    assert ai_agent._resume_path() == resumes_dir / "cv.tex"
    assert ai_agent._resume_path("../cv.tex") == resumes_dir / "cv.tex"
    assert "documentclass" in ai_agent.extract_resume_text()
    assert ai_agent.delete_resume("cv.tex") is True
    assert ai_agent.delete_resume("cv.tex") is False
    assert ai_agent.list_resumes() == []


@pytest.fixture
def in_memory_sessionmaker(monkeypatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    models.Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    monkeypatch.setattr("backend.database.database.SessionLocal", Session)
    try:
        yield Session
    finally:
        engine.dispose()


def _materials(kind: str) -> str:
    """Delimited output in the shape extract_bracket_section() demands."""
    return "\n".join(
        f"[{tag}]\n{kind} {tag.lower()}\n[/{tag}]"
        for tag in ("COVER_LETTER", "COLD_EMAIL", "TAILORED_RESUME")
    )


DRAFT = _materials("draft")
FIXED = _materials("fixed")


def _run(monkeypatch, verdict, **kwargs):
    """Drive the pipeline with a scripted LLM; returns (parsed lines, prompts seen)."""
    replies = iter([DRAFT, verdict, FIXED])
    prompts = []

    def fake_route(prompt, mode, settings, is_tex=False, is_cl=False, user_id=None):
        prompts.append(prompt)
        return next(replies)

    monkeypatch.setattr(ai_agent, "_route_generation", fake_route)

    async def collect():
        out = []
        async for chunk in ai_agent.generate_application_materials(
            "Staff Engineer", "Acme", location="Remote", description="Build things.", **kwargs
        ):
            out.append(json.loads(chunk))
        return out

    return asyncio.run(collect()), prompts


def test_generation_approved_path(in_memory_sessionmaker, resumes_dir, monkeypatch):
    (resumes_dir / "cv.tex").write_text(
        r"\documentclass{article}" + "\n" + r"\begin{document}" + "\nLed the payments rewrite.\n"
    )
    lines, prompts = _run(monkeypatch, "Looks good. [APPROVED]")

    assert lines[-1]["status"] == "success", lines[-1]
    assert lines[-1]["data"] == {
        "cover_letter": "draft cover_letter",
        "cold_email": "draft cold_email",
        "tailored_resume": "draft tailored_resume",
    }
    assert len(prompts) == 2, "Fixer must not run when the Critic approves"
    # apply_legacy.md's {location_str} / {format_directive} really got filled in.
    assert "Remote" in prompts[0]
    assert "COMPILABLE LaTeX" in prompts[0]
    assert "{" not in prompts[1] or "{location_str}" not in prompts[1]


def test_generation_revision_path_runs_fixer(in_memory_sessionmaker, resumes_dir, monkeypatch):
    (resumes_dir / "cv.tex").write_text("Shipped the migration.")
    lines, prompts = _run(monkeypatch, "Fabricated metric in bullet 2. [REVISION_REQUIRED]")

    assert len(prompts) == 3, "Fixer must run when the Critic requires a revision"
    assert lines[-1]["status"] == "success", lines[-1]
    assert lines[-1]["data"]["cover_letter"] == "fixed cover_letter"
    assert "draft cover_letter" in prompts[2]


def test_generation_errors_without_career_context(in_memory_sessionmaker, resumes_dir, monkeypatch):
    lines, _ = _run(monkeypatch, "[APPROVED]")
    assert lines[-1]["status"] == "error"
    assert "No career context" in lines[-1]["message"]


def test_settings_lookup_is_singleton(in_memory_sessionmaker, resumes_dir, monkeypatch):
    """Settings has no user_id column; the pipeline must read the single row."""
    with in_memory_sessionmaker() as db:
        db.add(models.Settings(profile_narrative="Ten years of backend work.", custom_guidelines="Be terse."))
        db.commit()

    lines, prompts = _run(monkeypatch, "[APPROVED]")
    assert lines[-1]["status"] == "success", lines[-1]
    assert "Ten years of backend work." in prompts[0]
    assert "Be terse." in prompts[0]


# --- "Knowledge base only" must really skip the resume -------------------------
# Regression: the UI's "Knowledge base only" option sent no resume name, and
# _resume_path(None) fell back to the *first* resume on disk, so generation was
# silently grounded in whatever file happened to be there.


def test_resume_path_empty_name_means_no_resume(resumes_dir):
    (resumes_dir / "cv.tex").write_text("Led the payments rewrite.")

    assert ai_agent._resume_path() == resumes_dir / "cv.tex"   # None -> primary
    assert ai_agent._resume_path("") is None                   # "" -> no resume
    assert ai_agent.extract_resume_text("") == ""
    assert ai_agent.delete_resume("") is False                 # and deletes nothing


def test_generation_knowledge_base_only_ignores_disk_resume(
    in_memory_sessionmaker, resumes_dir, monkeypatch
):
    (resumes_dir / "cv.tex").write_text(
        r"\documentclass{article}" + "\n" + r"\begin{document}" + "\nSECRET-RESUME-FACT\n"
    )
    with in_memory_sessionmaker() as db:
        db.add(models.Settings(profile_narrative="Ten years of backend work."))
        db.commit()

    lines, prompts = _run(monkeypatch, "[APPROVED]", resume_name="")

    assert lines[-1]["status"] == "success", lines[-1]
    assert "SECRET-RESUME-FACT" not in prompts[0], "resume leaked into a knowledge-base-only run"
    assert "Ten years of backend work." in prompts[0]
    # The prompt still asks for a tailored resume, so it must say where facts come from...
    assert "No original resume was provided" in prompts[0]
    # ...and must not demand LaTeX, since there is no preamble to preserve.
    assert "COMPILABLE LaTeX" not in prompts[0]
    assert "markdown format" in prompts[0]


def test_generation_without_resume_name_still_uses_primary(
    in_memory_sessionmaker, resumes_dir, monkeypatch
):
    """None (omitted) keeps the old behaviour: the primary resume is used."""
    (resumes_dir / "cv.tex").write_text("SECRET-RESUME-FACT")
    lines, prompts = _run(monkeypatch, "[APPROVED]")

    assert lines[-1]["status"] == "success", lines[-1]
    assert "SECRET-RESUME-FACT" in prompts[0]


# --- /api/generate/on-demand produces all three materials, and says so --------
# Regression: OnDemandRequest carried a `type` field the pipeline never read.


def test_on_demand_request_has_no_type_field():
    from backend.database import schemas

    assert "type" not in schemas.OnDemandRequest.model_fields
    # Old clients that still send it must not start failing.
    req = schemas.OnDemandRequest(company="Acme", title="Staff Engineer", description="x", type="resume")
    assert not hasattr(req, "type")
