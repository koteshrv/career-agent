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
UPLOAD_DIR.mkdir(exist_ok=True)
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
# left as-is because removing it without a verified non-interactive
# alternative would silently break the DEFAULT generation path (_generate()
# hardcodes cli_name="agy" for every mode). "--sandbox" is Antigravity CLI's
# own containment; verify its actual guarantees before trusting it alone.
_CLAUDE_BUILTIN_TOOLS = "Write,Edit,NotebookEdit,Bash,Task,Read,WebFetch,WebSearch,Glob,Grep"

def _build_bwrap_agy_cmd(prompt: str) -> list:
    """
    Builds a bwrap-sandboxed command for agy. This restricts agy's filesystem
    access to only what it needs (~/.gemini, keyring, D-Bus), while keeping
    network access so it can reach Google APIs.

    What agy CAN access inside the sandbox:
      - /usr, /lib, /lib64, /bin, /etc  (system binaries/libs — read-only)
      - ~/.gemini              (agy binary, config, auth — read-only)
      - ~/.config/Antigravity           (IDE profile — read-only)
      - ~/.local/share/keyrings         (GNOME keyring auth tokens — read-only)
      - /run/user/1000                  (D-Bus socket for keyring daemon — read-only)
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
    agy_bin = f"{home}/.gemini/bin/agy"

    bwrap_prefix = [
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
        "--ro-bind", f"{home}/.gemini", f"{home}/.gemini",
        "--ro-bind-try", f"{home}/.config/Antigravity", f"{home}/.config/Antigravity",
        "--ro-bind-try", f"{home}/.local/share/keyrings", f"{home}/.local/share/keyrings",
        "--ro-bind", xdg_runtime, xdg_runtime,
        "--unshare-pid",
        "--die-with-parent",
        "--setenv", "HOME", home,
        "--setenv", "XDG_RUNTIME_DIR", xdg_runtime,
        "--setenv", "DBUS_SESSION_BUS_ADDRESS", dbus_addr,
        agy_bin,
        "--sandbox", "--dangerously-skip-permissions", "-p",
        prompt,
    ]
    return bwrap_prefix


def _generate_cli(prompt: str, cli_name: str) -> str:
    """
    Invokes a local AI CLI tool (headless mode) for generation.
    Supports a variety of CLIs configured via the cmd_map.
    The 'agy' CLI is wrapped in a bwrap filesystem sandbox.
    """
    import shutil
    cli_name = cli_name.replace('cli_', '')

    cmd_map = {
        # `=` form: --disallowedTools is variadic, so a space-separated value
        # would swallow the prompt that gets appended below and parse its words
        # as further deny rules.
        "claude": ["claude", "-p", "--allowedTools=", f"--disallowedTools={_CLAUDE_BUILTIN_TOOLS}"],
        "codex": ["codex", "exec", "--sandbox", "read-only"],
        "gemini": ["gemini", "-p"],
        "opencode": ["opencode", "run"],
        "copilot": ["copilot", "-p"],
        "qwen": ["qwen", "-p"],
        "agy": None,   # built dynamically below via _build_bwrap_agy_cmd
        "grok": ["grok", "-p"],
        "kimi": ["kimi", "-p"]
    }

    if cli_name not in cmd_map:
        return f"Error: Unknown CLI '{cli_name}'"

    # Build the command — agy gets a bwrap sandbox
    if cli_name == "agy":
        if shutil.which("bwrap"):
            cmd = _build_bwrap_agy_cmd(prompt)
            logger.info("[agy] Running inside bwrap filesystem sandbox")
        else:
            logger.warning("[agy] bwrap not found — running unsandboxed")
            cmd = ["agy", "--sandbox", "--dangerously-skip-permissions", "-p", prompt]
    else:
        cmd = list(cmd_map[cli_name])
        cmd.append(prompt)

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=180
        )
        if result.returncode != 0:
            logger.error(f"[{cli_name}] CLI Error:\n{result.stderr}")
            return f"Error: {cli_name} returned code {result.returncode}\n{result.stderr}"
        

        if result.stderr:
            logger.info(f"[{cli_name}] CLI stderr output:\n{result.stderr}")
            

        logger.info(f"[{cli_name}] PROMPT FED TO AI:\n{prompt}\n--- END PROMPT ---")
        logger.info(f"[{cli_name}] FULL CLI STDOUT OUTPUT:\n{result.stdout.strip()}\n--- END OUTPUT ---")
        return result.stdout.strip()
    except FileNotFoundError:
        return f"Error: {cli_name} not found in PATH."
    except Exception as e:
        return str(e)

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

def _generate(prompt: str, api_key: str = None, model_name: str = None, user_id: int = None, provider: str = None) -> str:
    """
    Generation function. Uses Cerebras or Gemini API if configured,
    otherwise falls back to available local CLI (claude, agy).
    """
    # If user_id provided and no explicit provider given, check user settings
    if user_id and not provider:
        try:
            from backend.database.database import SessionLocal
            from backend.database import crud
            with SessionLocal() as db:
                user_settings = crud.get_settings(db, user_id)
                if user_settings:
                    provider = getattr(user_settings, "ai_mode", "gemini")
                    if provider == "cerebras":
                        api_key = getattr(user_settings, "cerebras_api_key", None) or api_key
                        model_name = getattr(user_settings, "cerebras_model", "llama3.1-8b") or model_name
        except Exception:
            pass

    if provider == "cerebras" and api_key:
        res = _generate_cerebras(prompt, api_key, model_name)
        if not res.startswith("Error:"):
            return res
        logger.warning(f"Cerebras generation failed ({res[:100]}). Falling back to Gemini or CLI...")

    if api_key and provider != "cerebras":
        try:
            from google import genai
            client = genai.Client(api_key=api_key)
            model = "gemini-2.5-flash"
            if model_name:
                first = model_name.split(",")[0].strip()
                if first:
                    model = first
            res = client.models.generate_content(model=model, contents=prompt)
            if res and res.text:
                return res.text
        except Exception as e:
            logger.error(f"Gemini API call failed: {e}. Falling back to CLI...")

    # Fallback to local CLI: try claude first (working and verified on PATH)
    res = _generate_cli(prompt, "claude")
    if not res.startswith("Error:"):
        return res

    logger.warning(f"Claude CLI failed ({res[:100]}), trying agy...")
    return _generate_cli(prompt, "agy")

def _route_generation(prompt: str, mode: str, settings: any, is_tex: bool = False, is_cl: bool = False, user_id: int = None) -> str:
    """
    Factory router for multi-provider AI generation.
    Routes to Cerebras, Cloud Private models, local CLIs, or defaults to the standard generate logic.
    """
    if mode == "cerebras":
        return _generate_cerebras(prompt, getattr(settings, "cerebras_api_key", None), getattr(settings, "cerebras_model", "llama3.1-8b"))
    elif mode in ("openai", "anthropic", "grok"):
        return "Error: Cloud Private mode not implemented."
    elif mode.startswith("cli_"):
        cli_name = mode.split("_", 1)[1]
        return _generate_cli(prompt, cli_name)
    else:
        return _generate(prompt, getattr(settings, "gemini_api_key", None), getattr(settings, "gemini_model", None), user_id, provider=getattr(settings, "ai_mode", "gemini"))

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
    tex_context = f"\n\nOriginal LaTeX Preamble (YOU MUST USE THIS):\n---\n{preamble}\n---\n" if preamble else ""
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
    ) if is_tex else ""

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
        format_directive="- The original resume is a LaTeX document. The tailored resume MUST be a COMPLETE, COMPILABLE LaTeX document preserving the original preamble." if is_tex else "- The tailored resume MUST be in markdown format."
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
        logger.error(f"AI Parse Error. Output: {draft_result[:500]}")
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
    
    yield json.dumps({"status": "progress", "message": f"Critic Feedback:\\n{review_result}"}) + "\n"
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
            "tailored_resume": tr
        }
    }) + "\n"


def ai_config_problem(settings) -> str:
    """Why the current ai_mode can't run unattended, or None when it can.
    Expects decrypted settings (crud.get_settings). Cloud modes need their key;
    local CLIs and Ollama need none."""
    mode = getattr(settings, "ai_mode", None) or "gemini"
    if mode.startswith("cli_") or mode in ("ollama", "local_cli"):
        return None
    key_field = "cerebras_api_key" if mode == "cerebras" else "gemini_api_key"
    return None if getattr(settings, key_field, None) else f"no {key_field} set for ai_mode '{mode}'"


def onboard_resume(resume_text: str, api_key: str = None, model_name: str = None, user_id: int = None, settings: any = None) -> dict:
    """
    Extracts a full onboarding profile from a resume.
    Uses AI to parse out target roles, compensation, narrative, and keywords.
    Returns a dictionary of the parsed structured JSON. With `settings`, routes
    through the configured ai_mode (_route_generation); otherwise _generate.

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

    if settings is not None:
        result = _route_generation(prompt, settings.ai_mode or "gemini", settings, user_id=user_id)
    else:
        result = _generate(prompt, api_key, model_name, user_id)
    if result.startswith("Error"):
        logger.error(f"Onboarding extraction error: {result}")
        raise ValueError(result)

    parsed = extract_json(result)   # raises ValueError on unparseable output
    if not isinstance(parsed, dict):
        raise ValueError(f"Expected a JSON object from the intake prompt, got {type(parsed).__name__}.")
    return parsed


def batch_evaluate_jobs(jobs_data: list, resume_text: str, api_key: str = None, model_name: str = None, user_id: int = None, provider: str = None) -> list:
    """
    Evaluates a batch of jobs against a provided resume.
    Returns a list of dictionaries with match scores.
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
        result = _generate(prompt, api_key, model_name, user_id, provider=provider)
        parsed = extract_json(result)
        # Must be the array of evaluation objects, not e.g. a "[1]" footnote
        # that happened to appear in the model's preamble.
        if not isinstance(parsed, list) or not all(isinstance(x, dict) for x in parsed):
            raise ValueError(f"Expected a JSON array of evaluation objects, got {type(parsed).__name__}.")
        return parsed
    except Exception as e:
        logger.error(f"Batch evaluation error: {e}")
        return []

def extract_job_metadata(raw_description: str, title: str, company: str, user_id: int = None, api_key: str = None, model_name: str = None, provider: str = None) -> dict:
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
        raw_res = _generate(prompt, api_key, model_name, user_id, provider=provider)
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
        logger.error(f"extract_job_metadata failed: {e}")
        return {}

