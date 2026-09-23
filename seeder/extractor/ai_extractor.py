"""
extractor/ai_extractor.py — Local CLI structured metadata extraction for Genesis Seeder
"""

import json
import logging
import os
import re
import subprocess
import time
from typing import Dict, Optional

logger = logging.getLogger(__name__)

def strip_code_fences(text: str) -> str:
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

_cumulative_tokens = {"in": 0, "out": 0, "total": 0}

def call_local_cli(prompt: str, preferred_cli: Optional[str] = None) -> str:
    """
    Executes local CLI in headless non-interactive mode.
    Tries preferred CLI first, then falls back to other available CLIs (agy -> claude).
    """
    global _cumulative_tokens
    default_cli = os.getenv("LOCAL_CLI", "agy")
    order = [preferred_cli] if preferred_cli else [default_cli, "claude"]
    order = [c for c in order if c]
    if "agy" not in order:
        order.append("agy")
    if "claude" not in order:
        order.append("claude")

    last_error = ""
    for cli_name in order:
        cmd = [cli_name, "-p", prompt]
        if cli_name == "agy":
            model = os.getenv("AGY_MODEL", "gemini-3.8-flash-low")
            cmd.extend(["--model", model, "--output-format", "json"])
        t_start = time.perf_counter()
        try:
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                stdin=subprocess.DEVNULL,
                timeout=120
            )
            elapsed_sec = time.perf_counter() - t_start
            if result.returncode == 0 and result.stdout.strip():
                stdout_text = result.stdout.strip()
                if cli_name == "agy":
                    try:
                        data = json.loads(stdout_text)
                        usage = data.get("usage", {})
                        in_tok = usage.get("input_tokens", 0)
                        out_tok = usage.get("output_tokens", 0)
                        tot_tok = usage.get("total_tokens", in_tok + out_tok)
                        duration = data.get("duration_seconds", elapsed_sec)
                        _cumulative_tokens["in"] += in_tok
                        _cumulative_tokens["out"] += out_tok
                        _cumulative_tokens["total"] += tot_tok
                        logger.info(
                            f"[AGY AI] in: {in_tok:,} | out: {out_tok:,} | total: {tot_tok:,} | "
                            f"Time: {duration:.2f}s (Cumulative Run: {_cumulative_tokens['total']:,} tokens)"
                        )
                        return data.get("response", "").strip()
                    except Exception:
                        pass
                logger.info(f"[{cli_name} AI] Extraction completed in {elapsed_sec:.2f}s")
                return stdout_text
            err_msg = f"{cli_name} returned code {result.returncode}: {result.stderr.strip()}"
            logger.warning(f"[{cli_name}] CLI attempt failed: {err_msg}")
            last_error = err_msg
        except FileNotFoundError:
            logger.debug(f"[{cli_name}] CLI not found on PATH.")
            last_error = f"{cli_name} not found"
        except Exception as e:
            logger.warning(f"[{cli_name}] Exception during CLI execution: {e}")
            last_error = str(e)

    raise RuntimeError(f"All local CLI extraction attempts failed. Last error: {last_error}")

def extract_job_metadata(raw_description: str, title: str, company: str, preferred_cli: Optional[str] = None) -> Dict:
    """
    Extracts structured AI metadata matching the OpenAPI StructuredMetadata specification:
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

    prompt = f"""You are an expert technical recruiter analyzing a job posting to extract factual, structured metadata and produce a clean, standardized Markdown Job Description.

Company: {company}
Title: {title}

Raw Scraped Job Description:
----------------------------------------
{raw_description[:10000]}
----------------------------------------

Extract the factual fields and clean the job description strictly from the posting:

1. "cleaned_description": A beautifully formatted, professional Markdown string of the core job posting.
   - Include: # {title}, ## About the Role / Summary, ## Key Responsibilities, ## Qualifications & Skills, and ## Compensation & Benefits (if stated).
   - EXCLUDE completely: All generic legal boilerplate (EEOC disclaimers, Equal Opportunity statements, At-Will disclaimers, E-Verify notices, California privacy notices, cookie notices, and recruitment agency disclaimers).
   - Preserve all technical requirements, technologies, years of experience, and role specifics.

2. "yoe_min": Integer minimum years of required experience (null if unstated or entry-level).
3. "yoe_max": Integer maximum years of required experience (null if unstated).
4. "seniority": One of "entry", "mid", "senior", "lead", "principal", or null.
5. "tech_stack": Array of core programming languages, frameworks, databases, and cloud tools explicitly mentioned (e.g. ["Python", "FastAPI", "PostgreSQL", "Docker", "AWS"]). Max 15 items.
6. "required_skills": Array of core technical/domain requirements (e.g. ["Distributed Systems", "REST APIs", "CI/CD"]). Max 10 items.
7. "remote_policy": Exactly one of "remote", "hybrid", or "onsite".
8. "location_restrictions": Array of country/region limits if stated (e.g. ["US Only", "India", "EU Timezones"]). Empty array if global or unstated.
9. "clearance_required": Boolean true ONLY if a government/security clearance (e.g. Secret, TS/SCI) is explicitly required. Otherwise false.
10. "visa_sponsorship": Boolean true if visa sponsorship is explicitly offered, false if stated not offered, or null if unmentioned.
11. "salary_min": Numeric annual base salary minimum if explicitly stated (null if unstated).
12. "salary_max": Numeric annual base salary maximum if explicitly stated (null if unstated).
13. "currency": 3-letter currency code (e.g. "USD", "INR", "EUR") or null.

Respond ONLY with a valid JSON object matching these exact keys. Do not wrap in conversational text.
"""
    try:
        raw_res = call_local_cli(prompt, preferred_cli=preferred_cli)
        clean_json = strip_code_fences(raw_res)
        match = re.search(r"\{.*\}", clean_json, re.DOTALL)
        if match:
            clean_json = match.group(0)
        parsed = json.loads(clean_json, strict=False)

        # Defensive schema coercion for StructuredMetadata
        metadata = {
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
            "currency": str(parsed["currency"]).upper() if parsed.get("currency") and len(str(parsed["currency"]).strip()) == 3 else None,
        }

        cleaned_desc = str(parsed.get("cleaned_description", "")).strip() if parsed.get("cleaned_description") else ""

        return {
            "cleaned_description": cleaned_desc,
            "structured_metadata": metadata,
            **metadata
        }
    except Exception as e:
        logger.error(f"extract_job_metadata failed: {e}")
        return {}

