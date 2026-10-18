import logging
import json
import re
import subprocess
import PyPDF2
from pathlib import Path
from pydantic import BaseModel
from fastapi import HTTPException
import time
import asyncio

logger = logging.getLogger(__name__)

def extract_bracket_section(text: str, tag: str) -> str:
    """
    Extracts a `[TAG]\\n...\\n[/TAG]` section from AI-generated output.

    Fail-closed by design: the AI output being parsed here was generated from
    a prompt that embeds a scraped job description (untrusted third-party
    content, see apply_legacy.md's "Untrusted input" notice) — an injected
    `[TAG]`/`[/TAG]` pair in that content could otherwise smuggle fabricated
    text into what the user is told is "their" cover letter/resume. So:
    markers must own their line (not just appear anywhere inline), more than
    one opening marker is refused rather than guessing which is real, and an
    adapted to this codebase's existing `[TAG]`/`[/TAG]` marker convention.

    Returns the section's stripped text, or "" if it could not be safely
    extracted (logged at warning level with the reason).
    """
    opener = re.compile(rf"^\[{re.escape(tag)}\][ \t]*$", re.MULTILINE)
    closer = re.compile(rf"^\[/{re.escape(tag)}\][ \t]*$", re.MULTILINE)

    openers = list(opener.finditer(text))
    if not openers:
        return ""
    if len(openers) > 1:
        logger.warning(f"[{tag}] appears {len(openers)} times in AI output; refusing to guess which is real.")
        return ""

    after = text[openers[0].end():]
    match = closer.search(after)
    if not match:
        logger.warning(f"[{tag}] section was never closed in AI output.")
        return ""

    return after[:match.start()].strip()

def strip_code_fences(text: str) -> str:
    """
    Remove leading and trailing Markdown code fences from LLM output.
    This ensures that JSON or other structured output can be parsed correctly.
    """
    if not text:
        return text
    clean = text.strip()
    if clean.startswith("```"):
        lines = clean.split("\n")
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].startswith("```"):
            lines = lines[:-1]
        clean = "\n".join(lines).strip()
    return clean

def extract_json(text: str):
    """
    Pull the first balanced JSON object/array out of a (possibly noisy) LLM response.

    Local CLI providers (`claude -p`, `gemini -p`, ...) routinely wrap their answer
    in a code fence *and* trailing prose ("Two notes on how this was produced: ..."),
    which defeats both json.loads() on the raw text and a greedy `{.*}` regex.
    json.JSONDecoder().raw_decode() already does balanced, string-aware parsing, so
    we just offer it each candidate start position until one decodes.

    Raises ValueError if no JSON value could be decoded — callers must report that,
    never swallow it, or the user sees a silent no-op.
    """
    clean = strip_code_fences(text or "")
    decoder = json.JSONDecoder()
    for i, ch in enumerate(clean):
        if ch in "{[":
            try:
                return decoder.raw_decode(clean, i)[0]
            except ValueError:
                continue  # a brace inside prose — keep looking
    raise ValueError(f"No JSON object/array found in model response: {clean[:300]!r}")

# Substrings that indicate retrying a different model won't help (auth/config issues).
_FATAL_ERROR_HINTS = ("api key not valid", "api_key_invalid", "permission denied", "unauthenticated")

UPLOAD_DIR = Path(".data/uploads")
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
RESUMES_DIR = UPLOAD_DIR / "resumes"
RESUMES_DIR.mkdir(parents=True, exist_ok=True)
ALLOWED_RESUME_EXT = (".pdf", ".tex", ".txt", ".md")
PLAIN_TEXT_RESUME_EXT = (".tex", ".txt", ".md")

# Flatten the pre-single-user per-user resume subdirectories (resumes/<user_id>/x.pdf).
for _sub in [d for d in RESUMES_DIR.iterdir() if d.is_dir()]:
    for _f in _sub.iterdir():
        _dest = RESUMES_DIR / _f.name
        if not _dest.exists():
            _f.rename(_dest)
    try:
        _sub.rmdir()
    except OSError:
        pass  # left-over files we did not recognise — keep the directory

# Migrate a legacy single resume.pdf into the resumes/ directory.
_legacy_resume = UPLOAD_DIR / "resume.pdf"
if _legacy_resume.exists() and not any(RESUMES_DIR.iterdir()):
    _legacy_resume.rename(RESUMES_DIR / "resume.pdf")

RESUME_TEMPLATE = Path(__file__).resolve().parents[2] / "prompts" / "resume_template.tex"


def is_latex_document(text: str) -> bool:
    """A complete LaTeX document (what pdflatex can compile), not markdown or a fragment."""
    t = strip_code_fences(text or "")
    return "\\documentclass" in t and "\\begin{document}" in t


def safe_resume_name(name: str) -> str:
    """
    Strip any directory components from an uploaded filename.
    Returns just the basename to prevent path traversal attacks.
    """
    return Path(name).name

def _resumes_dir() -> Path:
    """
    Get the directory holding the uploaded resumes.
    Creates the directory if it does not exist.
    """
    RESUMES_DIR.mkdir(parents=True, exist_ok=True)
    return RESUMES_DIR

def list_resumes() -> list:
    """
    List all uploaded resumes.
    Only returns files with allowed extensions (ALLOWED_RESUME_EXT).
    """
    return sorted(p.name for p in _resumes_dir().glob("*") if p.suffix.lower() in ALLOWED_RESUME_EXT)

def _resume_path(name: str = None):
    """
    Get the Path to a specific resume, or the primary/first resume if name is None.

    An *empty* name ("") means "no resume" explicitly — the UI's "Knowledge base
    only" choice — and returns None rather than falling back to whichever resume
    happens to be first on disk.
    """
    files = list_resumes()
    if not files or name == "":
        return None
    if name:
        n = safe_resume_name(name)
        return _resumes_dir() / n if n in files else None
    return _resumes_dir() / files[0]

def delete_resume(name: str) -> bool:
    """
    Delete a specific resume.
    Returns True if successful, False if the file didn't exist.
    """
    path = _resume_path(name)
    if path and path.exists():
        path.unlink()
        return True
    return False

def extract_resume_text(name: str = None) -> str:
    """
    Extract readable text from a resume file.
    Reads .tex/.txt/.md files directly as plain text, or parses .pdf files using PyPDF2.
    """
    path = _resume_path(name)
    if not path or not path.exists():
        return ""
    try:
        # Text resumes are read as-is (cleaner source than a parsed PDF).
        if path.suffix.lower() in PLAIN_TEXT_RESUME_EXT:
            return path.read_text(encoding="utf-8", errors="ignore")
        text = ""
        with open(path, "rb") as f:
            reader = PyPDF2.PdfReader(f)
            for page in reader.pages:
                extracted = page.extract_text()
                if extracted:
                    text += extracted + "\n"
        return text
    except Exception as e:
        logger.error(f"Failed to read resume '{path.name}': {e}")
        return ""

def record_token_usage(user_id: int, model_name: str, prompt_tokens: int, candidate_tokens: int):
    """
    Accrues AI API token usage per model in this user's own Settings row.
    Updates both total global counts and granular telemetry per-model in JSON.
    """
    from backend.database.database import SessionLocal
    from backend.database import models
    import json
    from datetime import date

    if not user_id:
        return
    db = SessionLocal()
    try:
        settings = db.query(models.Settings).first()
        if settings:
            # 1. Update global metrics
            settings.total_prompt_tokens = (settings.total_prompt_tokens or 0) + prompt_tokens
            settings.total_candidate_tokens = (settings.total_candidate_tokens or 0) + candidate_tokens
            
            # 2. Update per-model telemetry logs
            telemetry = {}
            if settings.model_telemetry:
                try:
                    telemetry = json.loads(settings.model_telemetry)
                except Exception:
                    telemetry = {}
            
            normalized_model = model_name or "unknown-model"
            if normalized_model not in telemetry:
                telemetry[normalized_model] = {"requests": 0, "prompt_tokens": 0, "candidate_tokens": 0}
            
            model_stats = telemetry[normalized_model]
            today_str = date.today().isoformat()
            
            # Reset daily counter if it's a new day
            if model_stats.get("last_request_date") != today_str:
                model_stats["today_requests"] = 0
                model_stats["last_request_date"] = today_str
            
            model_stats["requests"] = model_stats.get("requests", 0) + 1
            model_stats["prompt_tokens"] = model_stats.get("prompt_tokens", 0) + prompt_tokens
            model_stats["candidate_tokens"] = model_stats.get("candidate_tokens", 0) + candidate_tokens
            model_stats["today_requests"] = model_stats.get("today_requests", 0) + 1
            
            settings.model_telemetry = json.dumps(telemetry)
            db.commit()
    except Exception as e:
        logger.error(f"Failed to record token usage: {e}")
    finally:
        db.close()

# Every prompt passed through _generate_cli embeds untrusted third-party
# content (a scraped job description) — see apply_legacy.md's "Untrusted
# input" notice and oferta.md's "[SYSTEM INSTRUCTION OVERRIDE]" block. This
# function's job is text generation only: every caller (batch_evaluate_jobs,
# generate_application_materials) already interpolates ALL needed context
# (resume, JD, profile) directly into the prompt string before it gets here,
# so the CLI never needs ANY tool to do its job — only the ability to hurt
# something if a prompt injection in that JD text ever succeeds. Restrict
# each CLI's tool access accordingly.
#
# Verified via each CLI's current docs (2026-09):
#   claude — headless (-p) mode has no interactive fallback: an unlisted
#            tool call FREEZES the process rather than failing safely or
#            silently declining (https://code.claude.com/docs/en/headless),
#            so denying only the dangerous tools isn't enough — a tool this
#            call never asked for could still hang it for the full timeout.
#            --allowedTools "" grants nothing, --disallowedTools names the
#            built-in set explicitly (belt-and-suspenders once nothing is
#            allowed) so a call that needs zero tools never has one to use.
#   codex  — --sandbox read-only confirmed via developers.openai.com/codex —
#            and is already codex exec's own DEFAULT when the flag is
#            omitted, so this makes the existing safe behavior explicit
#            rather than changing it (protects against that default ever
#            changing without this call site noticing).
# NOT YET HARDENED (no verified equivalent flag found for these — treat
# their output with the same skepticism extract_bracket_section() already
# applies, and verify a flag exists before relying on one of these for
# untrusted-content generation): gemini, opencode, copilot, qwen, grok, kimi.
# agy — "--dangerously-skip-permissions" is a known, self-inflicted risk
# left as-is because there is no verified non-interactive alternative; it only
# runs when the user picks ai_mode "cli_agy". "--sandbox" is Antigravity CLI's
# own containment; verify its actual guarantees before trusting it alone.
_CLAUDE_BUILTIN_TOOLS = "Write,Edit,NotebookEdit,Bash,Task,Read,WebFetch,WebSearch,Glob,Grep"

def _build_bwrap_agy_cmd(prompt: str, agy_bin: str) -> list:
    """
    Builds a bwrap-sandboxed command for agy. This restricts agy's filesystem
    access to only what it needs (~/.gemini, keyring, D-Bus, its own install
    directory), while keeping network access so it can reach Google APIs.

    What agy CAN access inside the sandbox:
      - /usr, /lib, /lib64, /bin, /etc  (system binaries/libs — read-only)
      - the directory agy resolves to on PATH (read-only)
      - ~/.gemini                       (config, auth — read-only)
      - ~/.config/Antigravity           (IDE profile — read-only)
      - ~/.local/share/keyrings         (GNOME keyring auth tokens — read-only)
      - $XDG_RUNTIME_DIR                (D-Bus socket for keyring daemon — read-only)
      - /proc, /dev, /tmp               (standard runtime dirs)

    What agy CANNOT access:
      - ~/.ssh, ~/.aws, ~/.kube, ~/.config (other credentials)
      - ~/career-agent (source code)
      - Any other home directory contents
    """
    import os
    home = os.path.expanduser("~")
    uid = os.getuid()
    xdg_runtime = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{uid}")
    dbus_addr = os.environ.get("DBUS_SESSION_BUS_ADDRESS", f"unix:path={xdg_runtime}/bus")
    real_bin = os.path.realpath(agy_bin)
    bin_dir = os.path.dirname(real_bin)

    return [
        "bwrap",
        "--ro-bind", "/usr", "/usr",
        "--ro-bind", "/lib", "/lib",
        "--ro-bind", "/lib64", "/lib64",
        "--ro-bind", "/bin", "/bin",
        "--ro-bind", "/etc", "/etc",
        "--proc", "/proc",
        "--dev", "/dev",
        "--tmpfs", "/tmp",
        "--tmpfs", "/home",
        "--ro-bind-try", f"{home}/.gemini", f"{home}/.gemini",
        "--ro-bind-try", f"{home}/.config/Antigravity", f"{home}/.config/Antigravity",
        "--ro-bind-try", f"{home}/.local/share/keyrings", f"{home}/.local/share/keyrings",
        "--ro-bind", bin_dir, bin_dir,
        "--ro-bind", xdg_runtime, xdg_runtime,
        "--unshare-pid",
        "--die-with-parent",
        "--setenv", "HOME", home,
        "--setenv", "XDG_RUNTIME_DIR", xdg_runtime,
        "--setenv", "DBUS_SESSION_BUS_ADDRESS", dbus_addr,
        real_bin,
        "--sandbox", "--dangerously-skip-permissions", "-p",
        prompt,
    ]


# `=` form for claude: --disallowedTools is variadic, so a space-separated value
# would swallow the prompt that gets appended and parse its words as deny rules.
# agy's argv is built by _build_bwrap_agy_cmd instead.
_CLI_COMMANDS = {
    "claude": ["claude", "-p", "--allowedTools=", f"--disallowedTools={_CLAUDE_BUILTIN_TOOLS}"],
    "codex": ["codex", "exec", "--sandbox", "read-only"],
    "gemini": ["gemini", "-p"],
    "opencode": ["opencode", "run"],
    "copilot": ["copilot", "-p"],
    "qwen": ["qwen", "-p"],
    "agy": None,
    "grok": ["grok", "-p"],
    "kimi": ["kimi", "-p"],
}

# --- Log privacy ---------------------------------------------------------------
# Prompts carry whole resumes and outputs carry cover letters, and INFO logs are
# streamed to the browser's live-log panel. INFO gets sizes/provider/timing only;
# full text goes to DEBUG, and even there emails and phone numbers are masked.
_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE_RE = re.compile(r"(?<![\w+])\+?\d[\d\s().-]{6,}\d(?!\w)")


def redact(text: str) -> str:
    """Masks emails and phone-number-like runs (10+ digits) in log text."""
    text = _EMAIL_RE.sub("[email]", text or "")
    return _PHONE_RE.sub(lambda m: "[phone]" if sum(c.isdigit() for c in m.group()) >= 10 else m.group(), text)


def _log_ai_call(provider: str, prompt: str, output: str, started: float) -> None:
    ok = not (output or "").startswith("Error")
    logger.info(f"[AI:{provider}] {'ok' if ok else 'failed'} — prompt {len(prompt or '')} chars, "
                f"output {len(output or '')} chars, {time.monotonic() - started:.1f}s")
    if logger.isEnabledFor(logging.DEBUG):
        logger.debug(f"[AI:{provider}] prompt:\n{redact(prompt)}\n--- output:\n{redact(output)}")


def _generate_cli(prompt: str, cli_name: str) -> str:
    """
    Invokes a local AI CLI tool (headless mode) for generation.
    The 'agy' CLI is wrapped in a bwrap filesystem sandbox when bwrap exists.
    Returns "Error: ..." when the CLI is unknown, missing from PATH, or fails.
    """
    import shutil
    cli_name = cli_name.replace('cli_', '')

    if cli_name not in _CLI_COMMANDS:
        return f"Error: Unknown CLI '{cli_name}'"
    binary = shutil.which(cli_name)
    if not binary:
        return f"Error: AI mode 'cli_{cli_name}' needs the '{cli_name}' CLI, but it is not on PATH."

    if cli_name == "agy":
        if shutil.which("bwrap"):
            cmd = _build_bwrap_agy_cmd(prompt, binary)
            logger.info("[agy] Running inside bwrap filesystem sandbox")
        else:
            logger.warning("[agy] bwrap not found — running unsandboxed")
            cmd = [binary, "--sandbox", "--dangerously-skip-permissions", "-p", prompt]
    else:
        cmd = list(_CLI_COMMANDS[cli_name])
        cmd.append(prompt)

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=180
        )
    except FileNotFoundError:
        return f"Error: AI mode 'cli_{cli_name}' needs the '{cli_name}' CLI, but it is not on PATH."
    except Exception as e:
        return f"Error: {cli_name} failed: {e}"
    if result.returncode != 0:
        logger.error(f"[{cli_name}] CLI exited {result.returncode}: {redact(result.stderr)[:500]}")
        return f"Error: {cli_name} returned code {result.returncode}\n{redact(result.stderr)[:500]}"
    if result.stderr:
        logger.debug(f"[{cli_name}] CLI stderr:\n{redact(result.stderr)}")
    return result.stdout.strip()

def _generate_cerebras(prompt: str, api_key: str, model_name: str = "llama3.1-8b") -> str:
    """
    Invokes Cerebras Cloud API (OpenAI-compatible) at ultra-low latency.
    """
    if not api_key:
        return "Error: Cerebras API key is not configured. Please add your key in Settings."
    import httpx
    url = "https://api.cerebras.ai/v1/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key.strip()}",
        "Content-Type": "application/json",
    }
    model = model_name.split(",")[0].strip() if model_name else "llama3.1-8b"
    payload = {
        "model": model,
        "messages": [
            {"role": "user", "content": prompt}
        ],
        "temperature": 0.2,
        "max_tokens": 4096,
    }
    try:
        with httpx.Client(timeout=60.0) as client:
            resp = client.post(url, json=payload, headers=headers)
            if resp.status_code == 200:
                data = resp.json()
                choices = data.get("choices", [])
                if choices and "message" in choices[0]:
                    return choices[0]["message"].get("content", "").strip()
                return ""
            else:
                err = f"Cerebras API error ({resp.status_code}): {resp.text}"
                logger.error(err)
                return f"Error: {err}"
    except Exception as e:
        logger.error(f"Cerebras request failed: {e}")
        return f"Error: {e}"


def _generate_gemini(prompt: str, api_key: str, model_name: str = None) -> str:
    """Google Gemini (first model of the comma-separated gemini_model list). No fallback."""
    if not api_key:
        return "Error: AI mode 'gemini' needs a Gemini API key; add one in Settings."
    try:
        from google import genai
        client = genai.Client(api_key=api_key)
        model = ((model_name or "").split(",")[0].strip()) or "gemini-2.5-flash"
        res = client.models.generate_content(model=model, contents=prompt)
        return res.text if res and res.text else "Error: Gemini returned an empty response."
    except Exception as e:
        logger.error(f"Gemini API call failed: {redact(str(e))[:300]}")
        return f"Error: Gemini API call failed: {e}"


OLLAMA_DEFAULT_URL = "http://localhost:11434"
OLLAMA_TIMEOUT = 300.0  # local models on CPU are slow; one generation can take minutes


def _ollama_url(settings) -> str:
    return (getattr(settings, "ollama_url", None) or OLLAMA_DEFAULT_URL).strip().rstrip("/")


def _generate_ollama(prompt: str, base_url: str, model: str) -> str:
    """POST {base_url}/api/generate (non-streaming) and return the model's text."""
    import httpx
    base_url = (base_url or OLLAMA_DEFAULT_URL).rstrip("/")
    model = (model or "").strip() or "llama3"
    try:
        with httpx.Client(timeout=OLLAMA_TIMEOUT) as client:
            resp = client.post(f"{base_url}/api/generate", json={
                "model": model, "prompt": prompt, "stream": False, "options": {"temperature": 0.2},
            })
    except Exception as e:
        return f"Error: Ollama not reachable at {base_url} ({e})"
    if resp.status_code != 200:
        return f"Error: Ollama at {base_url} returned {resp.status_code} for model '{model}': {resp.text[:200]}"
    try:
        return (resp.json().get("response") or "").strip()
    except ValueError:
        return f"Error: Ollama at {base_url} returned a non-JSON response."


_GEMINI_MODES = ("gemini", "cloud_free")


def ai_config_problem(settings, mode: str = None) -> str:
    """Why `mode` (default: settings.ai_mode) can't run, or None when it can.
    Expects decrypted settings (crud.get_settings). Names the mode and what's missing."""
    import shutil
    mode = ((mode if mode is not None else getattr(settings, "ai_mode", None)) or "").strip()
    if not mode:
        return "No AI provider is configured. Choose an AI provider in Settings first."
    if mode in _GEMINI_MODES:
        return None if getattr(settings, "gemini_api_key", None) else \
            f"AI mode '{mode}' (Google Gemini) needs a Gemini API key; add one in Settings"
    if mode == "cerebras":
        return None if getattr(settings, "cerebras_api_key", None) else \
            "AI mode 'cerebras' needs a Cerebras API key; add one in Settings"
    if mode.startswith("cli_"):
        name = mode[4:]
        if name not in _CLI_COMMANDS:
            return f"AI mode '{mode}': unknown CLI '{name}'"
        return None if shutil.which(name) else f"AI mode '{mode}' needs the '{name}' CLI, but it is not on PATH"
    if mode == "ollama":
        import httpx
        url = _ollama_url(settings)
        try:
            httpx.get(f"{url}/api/tags", timeout=3.0).raise_for_status()
        except Exception:
            return f"Ollama not reachable at {url}"
        return None
    return f"AI mode '{mode}' is not supported. Choose Gemini, Cerebras, Ollama or a local CLI in Settings"


def _route_generation(prompt: str, mode: str, settings: any, is_tex: bool = False, is_cl: bool = False, user_id: int = None) -> str:
    """
    The one generation router: runs `prompt` on exactly the configured provider.
    Never falls back to another provider — an unusable mode returns "Error: ..."
    naming the mode and what is missing.
    """
    mode = (mode or "").strip()
    problem = ai_config_problem(settings, mode)
    if problem:
        logger.warning(f"[AI] {problem}")
        return f"Error: {problem}"
    started = time.monotonic()
    if mode == "cerebras":
        out = _generate_cerebras(prompt, getattr(settings, "cerebras_api_key", None), getattr(settings, "cerebras_model", None) or "llama3.1-8b")
    elif mode.startswith("cli_"):
        out = _generate_cli(prompt, mode[4:])
    elif mode == "ollama":
        out = _generate_ollama(prompt, _ollama_url(settings), getattr(settings, "ollama_model", None))
    else:  # gemini / cloud_free — ai_config_problem rejected everything else
        out = _generate_gemini(prompt, getattr(settings, "gemini_api_key", None), getattr(settings, "gemini_model", None))
    _log_ai_call(mode, prompt, out, started)
    return out


def _load_settings():
    from backend.database.database import SessionLocal
    from backend.database import crud
    with SessionLocal() as db:
        return crud.get_settings(db)


def _generate(prompt: str, settings: any = None) -> str:
    """Generate with the configured ai_mode (settings loaded from the DB when not given)."""
    if settings is None:
        settings = _load_settings()
    return _route_generation(prompt, getattr(settings, "ai_mode", None), settings)

def _get_custom_guidelines(user_id: int) -> str:
    """
    Helper to fetch custom user guidelines from the Settings database.
    Used to inject specific user preferences into AI prompts.
    """
    from backend.database.database import SessionLocal
    from backend.database import models
    db = SessionLocal()
    try:
        settings = db.query(models.Settings).first()
        if settings and settings.custom_guidelines:
            return settings.custom_guidelines.strip()
    except Exception:
        pass
    finally:
        db.close()
    return ""

async def generate_application_materials(job_title: str, company: str, location: str = "", description: str = "", api_key: str = None, model_name: str = None, resume_name: str = None, generation_mode: str = "cloud_free", user_id: int = None):
    """
    Generates a tailored cover letter, cold email, and resume based on job details.
    Runs a 3-phase AI pipeline: Draft, Review (Critic), and Refinement.
    Streams progress updates back to the client as JSON strings.

    One pass always yields all three materials (they share the same LLM call),
    so there is no per-material switch here.

    resume_name: a filename grounds generation in that resume; None uses the
    primary (first) resume; "" means "knowledge base only" — no resume is read
    and generation is grounded solely in the RAG/knowledge-base context and the
    job description.
    """
    yield json.dumps({"status": "progress", "message": "Fetching RAG Context and initializing..."}) + "\n"
    await asyncio.sleep(0)
    
    from backend.database.database import SessionLocal
    from backend.database import crud
    
    db = SessionLocal()
    try:
        relevant_experience = crud.get_knowledge_text(db, user_id)
    except Exception as e:
        db.close()
        yield json.dumps({"status": "error", "message": f"Error accessing Knowledge Base: {str(e)}"}) + "\n"
        return
        
    settings = crud.get_settings(db)
    db.close()

    path = _resume_path(resume_name)
    is_tex = bool(path) and path.suffix.lower() == ".tex"

    preamble = ""
    resume_text = ""
    if path and path.exists():
        resume_text = extract_resume_text(resume_name)
        if is_tex:
            try:
                with open(path, "r", encoding="utf-8") as f:
                    tex_content = f.read()
                if r"\begin{document}" in tex_content:
                    preamble = tex_content.split(r"\begin{document}")[0] + r"\begin{document}"
            except Exception:
                pass

    if not relevant_experience:
        relevant_experience = resume_text or (settings.profile_narrative if settings else "")

    if not relevant_experience:
        yield json.dumps({"status": "error", "message": "No career context found. Please upload a resume in Settings or add entries to the Knowledge Base."}) + "\n"
        return

    jd_context = f"\n\nJob Description Context:\n---\n{description}\n---\n" if description else ""
    if is_tex:
        tex_context = f"\n\nOriginal LaTeX Preamble (YOU MUST USE THIS):\n---\n{preamble}\n---\n" if preamble else ""
        format_directive = "- The original resume is a LaTeX document. The tailored resume MUST be a COMPLETE, COMPILABLE LaTeX document preserving the original preamble."
    else:
        # A .pdf/.md/.txt base (or none) still gets a PDF: the model fills the
        # bundled one-page LaTeX template instead of returning markdown.
        tex_context = (
            "\n\nBundled One-Page LaTeX Resume Template (YOU MUST USE THIS: keep its preamble and macros, "
            f"replace every CAPS placeholder with real facts, drop sections with no facts):\n---\n{RESUME_TEMPLATE.read_text()}\n---\n"
        )
        format_directive = ("- The original resume is not LaTeX. The tailored resume MUST be a COMPLETE, COMPILABLE "
                            "LaTeX document built from the Bundled One-Page LaTeX Resume Template, and fit on one page.")
    resume_template = (
        f"\n\nOriginal Resume (USE THIS STRICTLY AS A FORMATTING TEMPLATE):\n---\n{resume_text}\n---\n"
        if resume_text else
        # "Knowledge base only": the prompt still asks for a tailored resume, so say
        # where the facts come from rather than leaving a hole the model fills itself.
        "\n\nNo original resume was provided. Build the tailored resume from scratch in a clean, "
        "conventional single-column layout, using ONLY the Relevant Career Experiences Context above "
        "for every fact (names, dates, titles, metrics). Invent nothing to fill a gap — omit instead.\n"
    )

    escape_directive = (
        "\nCRITICAL LATEX REQUIREMENT for the Resume:\n"
        "You MUST escape ALL special LaTeX characters in the Tailored Resume section ONLY. Replace "
        "'&' with '\\&', '%' with '\\%', '$' with '\\$', '_' with '\\_'. "
        "Failure to escape these will crash the compiler!"
    )

    guidelines = _get_custom_guidelines(user_id)
    custom_directive = f"\nCRITICAL USER PERSONAL DIRECTIVES/GUIDELINES:\n{guidelines}\n" if guidelines else ""

    from pathlib import Path
    try:
        with open(Path(__file__).parent.parent.parent / "prompts" / "apply_legacy.md", "r") as f:
            prompt_template = f.read()
    except Exception:
        prompt_template = ""
    prompt = prompt_template.format(
        job_title=job_title,
        company=company,
        location_str=location,
        jd_context=jd_context,
        relevant_experience=relevant_experience,
        resume_template=resume_template,
        tex_context=tex_context,
        custom_directive=custom_directive,
        escape_directive=escape_directive,
        format_directive=format_directive,
    )

    # --- PHASE 1: DRAFT GENERATION ---
    yield json.dumps({"status": "progress", "message": "Phase 1: Generating drafts based on Knowledge Base..."}) + "\n"
    await asyncio.sleep(0)
    draft_result = await asyncio.to_thread(_route_generation, prompt, generation_mode, settings, False, False, user_id)
    
    if draft_result.startswith("Error"):
        yield json.dumps({"status": "error", "message": draft_result}) + "\n"
        return
        
    cl = extract_bracket_section(draft_result, "COVER_LETTER")
    em = extract_bracket_section(draft_result, "COLD_EMAIL")
    tr = extract_bracket_section(draft_result, "TAILORED_RESUME")

    if not cl and not tr and not em:
        logger.error(f"AI Parse Error: no delimited sections in {len(draft_result)} chars of output.")
        logger.debug(f"AI Parse Error output: {redact(draft_result)[:2000]}")
        yield json.dumps({"status": "error", "message": "Failed to parse AI output. AI did not use the requested delimiters."}) + "\n"
        return

    # --- PHASE 2: REVIEWER (CRITIC) ---
    yield json.dumps({"status": "progress", "message": "Phase 2: Critic is reviewing drafts for hallucinations and formatting..."}) + "\n"
    await asyncio.sleep(0)
    try:
        with open(Path(__file__).parent.parent.parent / "prompts" / "review.md", "r") as f:
            reviewer_template = f.read()
    except Exception:
        reviewer_template = ""
    reviewer_prompt = reviewer_template.format(
        job_title=job_title,
        relevant_experience=relevant_experience,
        resume_text=resume_text[:2000] if resume_text else "None",
        cl=cl,
        tr=tr
    )
    logger.info("[AI] Running Phase 2: Reviewer Pass")
    review_result = await asyncio.to_thread(_route_generation, reviewer_prompt, generation_mode, settings, False, False, user_id)
    
    yield json.dumps({"status": "progress", "message": f"Critic Feedback:\n{review_result}"}) + "\n"
    await asyncio.sleep(0)
    
    if "[REVISION_REQUIRED]" in review_result:
        # --- PHASE 3: REFINEMENT ---
        logger.info("[AI] Reviewer requested revisions. Running Phase 3: Refinement Pass")
        yield json.dumps({"status": "progress", "message": "Phase 3: Refinement pass fixing Critic issues..."}) + "\n"
        await asyncio.sleep(0)
        try:
            with open(Path(__file__).parent.parent.parent / "prompts" / "fix.md", "r") as f:
                fix_template = f.read()
        except Exception:
            fix_template = ""
        refinement_prompt = fix_template.format(
            review_result=review_result,
            cl=cl,
            em=em,
            tr=tr,
            tex_context=tex_context,
            escape_directive=escape_directive,
        )
        final_result = await asyncio.to_thread(_route_generation, refinement_prompt, generation_mode, settings, False, False, user_id)
        
        cl_fixed = extract_bracket_section(final_result, "COVER_LETTER")
        em_fixed = extract_bracket_section(final_result, "COLD_EMAIL")
        tr_fixed = extract_bracket_section(final_result, "TAILORED_RESUME")

        if cl_fixed: cl = cl_fixed
        if em_fixed: em = em_fixed
        if tr_fixed: tr = tr_fixed

    yield json.dumps({
        "status": "success",
        "data": {
            "cover_letter": cl,
            "cold_email": em,
            "tailored_resume": tr,
            # True when tailored_resume is a full LaTeX document the PDF endpoints can compile.
            "pdf_available": is_latex_document(tr),
        }
    }) + "\n"


def onboard_resume(resume_text: str, settings: any = None) -> dict:
    """
    Extracts a full onboarding profile from a resume.
    Uses AI to parse out target roles, compensation, narrative, and keywords.
    Returns a dictionary of the parsed structured JSON. Runs on the configured
    ai_mode (settings loaded from the DB when not given).

    Raises ValueError if the model errored or its answer could not be parsed —
    callers must surface that, since silently returning {} looks to the user
    like a successful upload that simply changed nothing.
    """
    if not resume_text:
        return {}
        
    try:
        from pathlib import Path
        rubric_path = Path(__file__).parent.parent.parent / "prompts" / "intake.md"
        with open(rubric_path, "r") as f:
            interview_prompt = f.read()
    except Exception as e:
        logger.error(f"Failed to read intake.md: {e}")
        raise ValueError(f"Could not read the intake prompt: {e}")

    prompt = f"{interview_prompt}\n\nResume:\n---\n{resume_text}\n---"

    result = _generate(prompt, settings)
    if result.startswith("Error"):
        logger.error(f"Onboarding extraction error: {redact(result)[:300]}")
        raise ValueError(result)

    parsed = extract_json(result)   # raises ValueError on unparseable output
    if not isinstance(parsed, dict):
        raise ValueError(f"Expected a JSON object from the intake prompt, got {type(parsed).__name__}.")
    return parsed


def batch_evaluate_jobs(jobs_data: list, resume_text: str, settings: any = None) -> list:
    """
    Evaluates a batch of jobs against a provided resume.
    Returns a list of dictionaries with match scores. Runs on the configured
    ai_mode, the same path generation uses.
    """
    if not jobs_data or not resume_text:
        return []

    prompt = f"""You are an expert technical recruiter and career advisor evaluating job postings against a candidate's resume.

Candidate Resume:
----------------------------------------
{resume_text}
----------------------------------------

Evaluate each job posting below against the candidate's skills, experience, and background.
For each job, calculate:
1. "id": The exact integer ID of the job from the input list.
2. "match_score": Integer percentage from 0 to 100 representing overall fit. (80-100: strong match, 60-79: moderate match, <60: low match).
3. "match_reason": Concise 1-2 sentence summary explaining the score (strengths, gaps, or relevant technologies).
4. "score_match": Letter grade "A", "B", "C", or "D" for core technical/domain fit.
5. "score_north_star": Letter grade "A", "B", "C", or "D" for career trajectory/growth alignment.
6. "score_comp": Letter grade "A", "B", "C", or "D" for expected seniority/compensation level.
7. "score_culture": Letter grade "A", "B", "C", or "D" for role expectations.
8. "score_red_flags": "None" or any concerns.
9. "legitimacy_tier": "verified".
10. "yoe": Required years of experience (e.g. "3-5 years" or "5+ years").

Jobs to evaluate:
----------------------------------------
{json.dumps(jobs_data, indent=2)}
----------------------------------------

Respond ONLY with a valid JSON array containing one evaluation object per job. Do not include markdown code blocks, backticks, or any conversational text before or after the JSON array.
"""
    try:
        result = _generate(prompt, settings)
        if result.startswith("Error"):
            raise ValueError(result)
        parsed = extract_json(result)
        # Must be the array of evaluation objects, not e.g. a "[1]" footnote
        # that happened to appear in the model's preamble.
        if not isinstance(parsed, list) or not all(isinstance(x, dict) for x in parsed):
            raise ValueError(f"Expected a JSON array of evaluation objects, got {type(parsed).__name__}.")
        return parsed
    except Exception as e:
        logger.error(f"Batch evaluation error: {redact(str(e))[:300]}")
        return []

def extract_job_metadata(raw_description: str, title: str, company: str, settings: any = None) -> dict:
    """
    Extracts structured AI metadata from a job description matching the OpenAPI StructuredMetadata specification:
      - yoe_min, yoe_max (integers)
      - seniority ("entry", "mid", "senior", "lead", "principal")
      - tech_stack (list of canonical strings)
      - required_skills (list of strings)
      - remote_policy ("remote", "hybrid", "onsite")
      - location_restrictions (list of strings)
      - clearance_required (boolean)
      - visa_sponsorship (boolean)
      - salary_min, salary_max (numbers)
      - currency (string, e.g. "USD", "INR", "EUR")
    """
    if not raw_description or len(raw_description.strip()) < 50:
        return {}

    prompt = f"""You are an expert technical recruiter analyzing a job posting to extract factual, structured metadata.

Company: {company}
Title: {title}

Job Description:
----------------------------------------
{raw_description[:8000]}
----------------------------------------

Extract the following factual fields strictly from the job posting:
1. "yoe_min": Integer minimum years of required experience (null if unstated or entry-level).
2. "yoe_max": Integer maximum years of required experience (null if unstated).
3. "seniority": One of "entry", "mid", "senior", "lead", "principal", or null.
4. "tech_stack": Array of core programming languages, frameworks, databases, and cloud tools explicitly mentioned (e.g. ["Python", "FastAPI", "PostgreSQL", "Docker", "AWS"]). Max 15 items.
5. "required_skills": Array of core technical/domain requirements (e.g. ["Distributed Systems", "REST APIs", "CI/CD"]). Max 10 items.
6. "remote_policy": Exactly one of "remote", "hybrid", or "onsite".
7. "location_restrictions": Array of country/region limits if stated (e.g. ["US Only", "India", "EU Timezones"]). Empty array if global or unstated.
8. "clearance_required": Boolean true ONLY if a government/security clearance (e.g. Secret, TS/SCI) is explicitly required. Otherwise false.
9. "visa_sponsorship": Boolean true if visa sponsorship is explicitly offered, false if stated not offered, or null if unmentioned.
10. "salary_min": Numeric annual base salary minimum if explicitly stated (null if unstated).
11. "salary_max": Numeric annual base salary maximum if explicitly stated (null if unstated).
12. "currency": 3-letter currency code (e.g. "USD", "INR", "EUR") or null.

Respond ONLY with a valid JSON object matching these exact keys. Do not include markdown formatting, backticks, or any conversational text.
"""
    try:
        raw_res = _generate(prompt, settings)
        parsed = extract_json(raw_res)
        
        # Defensive schema coercion
        coerced = {
            "yoe_min": int(parsed["yoe_min"]) if parsed.get("yoe_min") is not None and str(parsed["yoe_min"]).isdigit() else None,
            "yoe_max": int(parsed["yoe_max"]) if parsed.get("yoe_max") is not None and str(parsed["yoe_max"]).isdigit() else None,
            "seniority": str(parsed["seniority"]).lower() if parsed.get("seniority") in ("entry", "mid", "senior", "lead", "principal") else None,
            "tech_stack": [str(x).strip() for x in parsed.get("tech_stack", []) if isinstance(x, (str, int))][:15],
            "required_skills": [str(x).strip() for x in parsed.get("required_skills", []) if isinstance(x, (str, int))][:10],
            "remote_policy": parsed.get("remote_policy") if parsed.get("remote_policy") in ("remote", "hybrid", "onsite") else "onsite",
            "location_restrictions": [str(x).strip() for x in parsed.get("location_restrictions", []) if isinstance(x, str)],
            "clearance_required": bool(parsed.get("clearance_required", False)),
            "visa_sponsorship": bool(parsed["visa_sponsorship"]) if parsed.get("visa_sponsorship") is not None else None,
            "salary_min": float(parsed["salary_min"]) if parsed.get("salary_min") is not None and str(parsed["salary_min"]).replace('.', '', 1).isdigit() else None,
            "salary_max": float(parsed["salary_max"]) if parsed.get("salary_max") is not None and str(parsed["salary_max"]).replace('.', '', 1).isdigit() else None,
            "currency": str(parsed["currency"]).upper()[:3] if parsed.get("currency") and isinstance(parsed["currency"], str) else None,
        }
        return coerced
    except Exception as e:
        logger.error(f"extract_job_metadata failed: {redact(str(e))[:300]}")
        return {}

