"""
extractor/ai_extractor.py — High-throughput parallel structured metadata extraction
using Google AI Studio Gemma models (gemma-4-31b-it & gemma-4-26b-a4b-it) with
dual-model slot pooling, per-slot rate limiting, and graceful 429/503 failover.
"""

import asyncio
import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

# (model, nominal daily request limit). A name the API does not know answers 404
# and is retired for the run, so a stale entry costs one request, not a hang.
DEFAULT_MODELS: List[Tuple[str, int]] = [
    ("gemini-3.5-flash-lite", 500),
    ("gemini-3.1-flash-lite", 500),
    ("gemini-2.5-flash", 20),
    ("gemini-2.5-flash-lite", 20),
    ("gemini-3-flash", 20),
    ("gemini-3.5-flash", 20),
    ("gemini-3.6-flash", 20),
    ("gemini-3.8-flash", 20),
]
# A slot that answers 429 this many times in a row without a success is retired for the run.
MAX_429_STRIKES = 3


def models_from_env() -> List[Tuple[str, int]]:
    """GEMINI_MODELS="m1,m2,..." overrides DEFAULT_MODELS (order = preference)."""
    names = [m.strip() for m in os.getenv("GEMINI_MODELS", "").split(",") if m.strip()]
    known = dict(DEFAULT_MODELS)
    return [(m, known.get(m, 20)) for m in names] or list(DEFAULT_MODELS)


def _model_tag(model_name: str) -> str:
    clean = model_name.replace("models/", "")
    if "flash-lite" in clean:
        parts = clean.split("-")
        version = parts[1] if len(parts) > 1 else ""
        return f"{version}fl"
    elif "flash" in clean:
        parts = clean.split("-")
        version = parts[1] if len(parts) > 1 else ""
        return f"{version}f"
    elif "31b" in clean:
        return "31b"
    elif "26b" in clean:
        return "26b"
    return clean[:6]


class RateLimitException(Exception):
    """Raised when Google AI Studio returns HTTP 429 (quota) or 503 (high demand)."""
    def __init__(self, retry_after: float = 20.0, message: str = "Rate limit or high demand", status_code: int = 429, daily: bool = False):
        super().__init__(message)
        self.retry_after = retry_after
        self.status_code = status_code
        self.daily = daily  # a per-day quota: nothing left on this slot until tomorrow


class ModelNotFound(RuntimeError):
    """HTTP 404: the model name does not exist for this API."""


class KeyRejected(RuntimeError):
    """HTTP 400/401/403 naming the API key (invalid, revoked, API not enabled)."""


class QuotaExhausted(RuntimeError):
    """Every slot is retired (daily quota, unknown model) or the wait budget ran out."""


@dataclass
class GemmaSlot:
    """Represents a dedicated (API Key, Model) processing channel."""
    key: str
    model: str
    name: str
    daily_limit: int = 500
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    cooldown_until: float = 0.0
    total_requests: int = 0
    total_errors: int = 0
    total_in_tokens: int = 0
    total_out_tokens: int = 0
    is_exhausted: bool = False
    strikes: int = 0  # consecutive 429s since the last success

    @property
    def is_cooling_down(self) -> bool:
        return self.is_exhausted or time.monotonic() < self.cooldown_until

    @property
    def remaining_cooldown(self) -> float:
        if self.is_exhausted: return float("inf")
        return max(0.0, self.cooldown_until - time.monotonic())


class SlotPool:
    """
    Manages a collection of execution slots across multiple API keys and models.
    Every API key yields multiple execution slots based on MODELS_CONFIG.
    """

    def __init__(
        self,
        api_keys: Optional[List[str]] = None,
        models_config: Optional[List[Tuple[str, int]]] = None,
    ):
        raw_keys = api_keys or self._discover_keys()
        self.models_config = models_config or models_from_env()
        self.slots: List[GemmaSlot] = []
        self._rr_index = 0
        self._pool_lock = asyncio.Lock()
        self._cumulative_tokens = {"in": 0, "out": 0, "total": 0}

        for idx, key in enumerate(raw_keys, 1):
            key_snippet = f"...{key[-6:]}" if len(key) > 6 else f"K{idx}"
            for model_name, daily_limit in self.models_config:
                m_tag = _model_tag(model_name)
                self.slots.append(
                    GemmaSlot(
                        key=key,
                        model=model_name,
                        daily_limit=daily_limit,
                        name=f"Key{idx}[{key_snippet}|{m_tag}]",
                    )
                )

        if not self.slots:
            logger.warning("[SlotPool] No API keys configured! Set GEMINI_API_KEYS (or GEMMA_API_KEYS) in .env.")
        else:
            logger.info(
                f"[SlotPool] Initialized {len(self.slots)} parallel slots across "
                f"{len(raw_keys)} API keys with {len(self.models_config)} models per key."
            )

    @staticmethod
    def _discover_keys() -> List[str]:
        keys = []
        env_keys = (
            os.getenv("GEMINI_API_KEYS")
            or os.getenv("GOOGLE_API_KEYS")
            or os.getenv("AI_API_KEYS")
            or os.getenv("GEMMA_API_KEYS", "")
        )
        if env_keys:
            keys.extend([k.strip() for k in env_keys.split(",") if k.strip()])
            clean_str = env_keys.strip().strip("[]").strip("'\"")
            raw_tokens = re.split(r"[,;\s]+", clean_str)
            for t in raw_tokens:
                clean_k = t.strip().strip("'\"")
                if clean_k and (clean_k.startswith("AIza") or len(clean_k) > 15):
                    keys.append(clean_k)
        if not keys:
            single = (
                os.getenv("GEMINI_API_KEY")
                or os.getenv("GOOGLE_API_KEY")
                or os.getenv("AI_API_KEY")
                or os.getenv("GEMMA_API_KEY")
            )
            if single:
                keys.append(single.strip())
                clean_s = single.strip().strip("'\"")
                if clean_s:
                    keys.append(clean_s)
        return list(dict.fromkeys(keys))

    @property
    def total_slots(self) -> int:
        return len(self.slots)

    @property
    def num_keys(self) -> int:
        return len({s.key for s in self.slots})

    async def acquire_slot(self, max_wait: Optional[float] = None) -> Optional[GemmaSlot]:
        """
        Leases a slot that is neither in use nor cooling down. Returns None, never
        blocks forever, when every slot is retired or nothing frees up within
        `max_wait` seconds (AI_MAX_SLOT_WAIT, default 600).
        """
        if max_wait is None:
            max_wait = float(os.getenv("AI_MAX_SLOT_WAIT", "600"))
        deadline = time.monotonic() + max_wait
        while True:
            async with self._pool_lock:
                live = [s for s in self.slots if not s.is_exhausted]
                if not live:
                    return None
                total = len(self.slots)
                for i in range(total):
                    idx = (self._rr_index + i) % total
                    slot = self.slots[idx]
                    if not slot.is_cooling_down and not slot.lock.locked():
                        self._rr_index = (idx + 1) % total
                        await slot.lock.acquire()  # free and we hold the pool lock: no wait
                        return slot
                # A slot that is merely in use has remaining_cooldown 0.
                soonest = min(s.remaining_cooldown for s in live)
            left = deadline - time.monotonic()
            if soonest > left or left <= 0:
                return None
            await asyncio.sleep(min(max(soonest, 0.2), 1.0, left))

    def retire(self, slot: GemmaSlot, reason: str):
        slot.is_exhausted = True
        logger.warning(f"🚨 [{slot.name}] retired for this run: {reason}")

    def retire_model(self, model: str, reason: str):
        for s in self.slots:
            if s.model == model and not s.is_exhausted:
                self.retire(s, reason)

    def retire_key(self, key: str, reason: str):
        for s in self.slots:
            if s.key == key and not s.is_exhausted:
                self.retire(s, reason)

    def release_slot(self, slot: GemmaSlot):
        if slot.lock.locked():
            slot.lock.release()

    def report_cooldown(self, slot: GemmaSlot, retry_after: float = 20.0, reason: str = "Rate limit/load"):
        slot.cooldown_until = time.monotonic() + retry_after
        slot.total_errors += 1
        logger.warning(
            f"⚠️  [{slot.name}] {reason}! Cooling down for {retry_after:.1f}s. "
            f"Failing over to remaining active slots."
        )

    def report_success(self, slot: GemmaSlot, in_tokens: int, out_tokens: int, duration_sec: float):
        slot.total_requests += 1
        slot.total_in_tokens += in_tokens
        slot.total_out_tokens += out_tokens
        self._cumulative_tokens["in"] += in_tokens
        self._cumulative_tokens["out"] += out_tokens
        self._cumulative_tokens["total"] += in_tokens + out_tokens

        logger.info(
            f"[{slot.name}] Extracted in {duration_sec:.2f}s | "
            f"Tokens: in={in_tokens:,}, out={out_tokens:,} | "
            f"Run Total: {self._cumulative_tokens['total']:,} tokens"
        )


def strip_thought_and_code_fences(text: str) -> str:
    """Removes Gemma <thought> blocks and markdown code wrappers."""
    if not text:
        return ""
    clean = text.strip()
    # Strip <thought>...</thought> blocks if present
    if "</thought>" in clean:
        clean = clean.split("</thought>", 1)[1].strip()

    # Strip code block fences
    if clean.startswith("```"):
        lines = clean.split("\n")
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].startswith("```"):
            lines = lines[:-1]
        clean = "\n".join(lines).strip()
    return clean


async def call_gemma_api(
    prompt: str,
    slot: GemmaSlot,
    client: httpx.AsyncClient,
    timeout: float = 120.0,
    max_output_tokens: int = 32768,
) -> Tuple[str, Dict, float]:
    """
    Executes a generateContent request against Google AI Studio with the leased slot.
    """
    clean_model = slot.model.replace("models/", "")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent?key={slot.key}"

    generation_config = {
        "temperature": 0.0,
        "maxOutputTokens": max_output_tokens,
    }
    if "gemini" in clean_model.lower():
        generation_config["responseMimeType"] = "application/json"

    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt}
                ]
            }
        ],
        "generationConfig": generation_config,
    }

    t0 = time.perf_counter()
    resp = await client.post(url, json=payload, timeout=timeout)
    elapsed = time.perf_counter() - t0

    # Handle 429 (Resource Exhausted) and 503 (Model High Demand / Temporarily Unavailable)
    if resp.status_code in (429, 500, 502, 503, 504):
        retry_after = 20.0
        try:
            ra_hdr = resp.headers.get("retry-after")
            m = re.search(r'"retryDelay":\s*"(\d+(?:\.\d+)?)s"', resp.text)
            if ra_hdr:
                retry_after = float(ra_hdr)
            elif m:
                retry_after = float(m.group(1))
        except Exception:
            pass
        raise RateLimitException(
            retry_after=retry_after,
            message=f"HTTP {resp.status_code} from {slot.name} (server load/rate limit): {resp.text[:200]}",
            status_code=resp.status_code,
            # Google names the violated quota, e.g. "GenerateRequestsPerDayPerProjectPerModel-FreeTier".
            daily=resp.status_code == 429 and "PerDay" in resp.text,
        )

    if resp.status_code == 404:
        raise ModelNotFound(f"HTTP 404 from {slot.name}: {resp.text[:200]}")
    if resp.status_code in (400, 401, 403) and "API_KEY" in resp.text.upper().replace(" ", "_"):
        raise KeyRejected(f"HTTP {resp.status_code} from {slot.name}: {resp.text[:200]}")

    if resp.status_code != 200:
        raise RuntimeError(f"HTTP {resp.status_code} from {slot.name}: {resp.text[:300]}")

    data = resp.json()
    candidates = data.get("candidates", [])
    if not candidates:
        raise ValueError(f"No candidates returned from {slot.name}: {data}")

    parts = candidates[0].get("content", {}).get("parts", [])
    raw_text = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()
    if not raw_text and parts:
        raw_text = parts[-1].get("text", "").strip()

    usage_meta = data.get("usageMetadata", {})
    usage = {
        "in": usage_meta.get("promptTokenCount", 0),
        "out": usage_meta.get("candidatesTokenCount", 0),
        "total": usage_meta.get("totalTokenCount", 0),
    }

    return raw_text, usage, elapsed


# Shared by both prompt builders. Without these rules the model fills every field:
# of the 29,706 enriched rows in seeder.db, 99.6% had a yoe_min and 21% of those
# JDs contain no "year"/"yr" token at all, while 68% of rows carried a currency
# with no salary figure anywhere (Stripe Dublin -> USD).
_FIELD_RULES = """FIELD RULES (null is the correct answer when the posting does not say it — a guess is worse than null):
- yoe_min / yoe_max: integers taken ONLY from an explicit statement of years of experience ("3+ years", "5-8 yrs"), copying the posting's own numbers: "3+ years" is yoe_min 3, yoe_max null; "7.5 years" is yoe_min 7, yoe_max null. Never widen, round into or invent a range. If the posting states no number of years, BOTH MUST be null. Never infer years from the job title or from seniority.
- salary_min / salary_max / currency: ONLY from an explicit pay figure in the text. No figure in the text means all three are null; never guess a currency from the company, the country or the location. A figure in rupees (₹, INR, Rs, LPA, lakh, crore) is currency "INR".
- benefits / has_equity: ONLY what the posting itself lists. Never invent compensation or benefits ("Competitive salary", "Standard benefits", "Health insurance") the text does not state; nothing stated means [] / null.
- seniority: exactly one of "intern", "junior", "mid", "senior", "staff", "principal", "executive", or null.
- remote_policy: exactly one of "remote", "hybrid", "onsite", or null when the posting does not say. Never any other word (not "unknown", "no", "flexible", "office", "on-site", "not specified").
- employment_type: one of "full_time", "part_time", "contract", "internship", "temporary", or null.
- degree_required: one of "none", "associates", "bachelors", "masters", "phd", or null.
- Every other field: null (or [] for a list) when the posting does not state it."""


def build_extraction_prompt(company: str, title: str, raw_description: str) -> str:
    return f"""You are an automated JSON-only data extraction engine. Your sole task is to extract factual attributes from a job posting and format a clean Markdown job description.

CRITICAL CONSTRAINTS:
- Output MUST be a single, valid JSON object starting with '{{' and ending with '}}'.
- Do NOT output any analysis, notes, thinking steps, checklists, self-corrections, or text before or after the JSON.
- Exclude all legal boilerplate (EEOC, Equal Opportunity, privacy disclaimers, cookie banners) from cleaned_description.
- cleaned_description restates ONLY what the posting says. Never invent compensation or benefits ("Competitive salary", "Standard benefits") and never add a section the posting has no content for: omit unknown sections entirely instead of filling them.
- "is_expired": boolean (set to true ONLY if the text explicitly states the job has expired, was filled, is closed, is unavailable, or is no longer accepting applications; otherwise false). IMPORTANT: Do NOT set to true if the text merely states "technical difficulties", "access denied", "page not found", or indicates a scraper block.
- Do NOT output markdown code blocks (like ```json). Start directly with '{{'.

{_FIELD_RULES}

Example JSON output structure (its yoe_min, salary and currency are filled ONLY because this example's text says "3+ years" and "$120,000 - $140,000"; a posting that says neither gets null):
{{
  "is_expired": false,
  "cleaned_description": "# Software Engineer\\n\\n## About the Role\\nAcme is building scalable payment platforms...\\n\\n## Key Responsibilities\\n- Build backend services\\n- Collaborate with partners\\n\\n## Qualifications & Skills\\n- 3+ years experience with Python\\n\\n## Compensation & Benefits\\n$120,000 - $140,000 annual salary",
  "yoe_min": 3,
  "yoe_max": null,
  "seniority": "mid",
  "tech_stack": ["Python"],
  "required_skills": ["Backend Services", "API Development"],
  "remote_policy": "remote",
  "location_restrictions": ["US Only"],
  "location_city": "San Francisco",
  "location_state": "CA",
  "location_country": "US",
  "clearance_required": false,
  "visa_sponsorship": null,
  "salary_min": 120000,
  "salary_max": 140000,
  "currency": "USD",
  "employment_type": "full_time",
  "degree_required": "bachelors",
  "has_equity": null,
  "benefits": [],
  "travel_percentage": 0,
  "certifications_required": []
}}

---
Now process the following posting. Return ONLY the JSON object:

Company: {company}
Title: {title}

Raw Scraped Job Description:
----------------------------------------
{raw_description[:10000]}
----------------------------------------

JSON:"""


def build_batch_extraction_prompt(batch: List[Dict]) -> str:
    postings_text = []
    for idx, job in enumerate(batch):
        company = job.get("company", "Unknown")
        title = job.get("title", "Unknown")
        raw_desc = job.get("raw_description") or job.get("description") or ""
        truncated_desc = raw_desc[:8000].strip()
        postings_text.append(
            f"### POSTING [batch_id={idx}]\n"
            f"Company: {company}\n"
            f"Title: {title}\n"
            f"Description:\n{truncated_desc}\n"
        )

    jobs_block = "\n---\n".join(postings_text)

    return f"""You are an automated JSON-only data extraction engine.
Process the following batch of {len(batch)} job postings. For each posting, extract factual structured metadata. Do NOT rewrite, summarise or reproduce the job description: the description is stored as scraped.

CRITICAL CONSTRAINTS:
- Output MUST be a single, valid JSON array containing exactly {len(batch)} objects, starting with '[' and ending with ']'.
- Each object in the array MUST include 'batch_id' matching the integer batch_id in the input.
- Do NOT output any analysis, notes, thinking steps, markdown explanations, or text before or after the JSON.
- Do NOT output a 'cleaned_description' or any other long free text; metadata fields only.
- "is_expired": boolean (set to true ONLY if the text explicitly states the job has expired, was filled, is closed, is unavailable, or is no longer accepting applications; otherwise false). IMPORTANT: Do NOT set to true if the text merely states "technical difficulties", "access denied", "page not found", or indicates a scraper block.
- Do NOT wrap in markdown code blocks (no ```json). Start directly with '[' and end with ']'.

{_FIELD_RULES}

Required schema for each item in the array (null here means "the posting did not say"):
{{
  "batch_id": 0,
  "is_expired": false,
  "yoe_min": null,
  "yoe_max": null,
  "seniority": "mid",
  "tech_stack": ["Python", "Docker"],
  "required_skills": ["Backend Development", "API Design"],
  "remote_policy": "onsite",
  "location_restrictions": ["US Only"],
  "location_city": "San Francisco",
  "location_state": "CA",
  "location_country": "US",
  "clearance_required": false,
  "visa_sponsorship": null,
  "salary_min": null,
  "salary_max": null,
  "currency": null,
  "employment_type": "full_time",
  "degree_required": "bachelors",
  "has_equity": null,
  "benefits": [],
  "travel_percentage": null,
  "certifications_required": []
}}

---
INPUT BATCH OF {len(batch)} POSTINGS:

{jobs_block}

JSON Array:"""


async def extract_batch_metadata_async(
    batch: List[Dict],
    slot_pool: SlotPool,
    max_retries: int = 7,
    http_client: Optional[httpx.AsyncClient] = None,
    on_slot_acquired: Optional[Callable[[GemmaSlot], None]] = None,
    max_output_tokens: int = 32768,
) -> List[Dict]:
    """
    Extracts structured metadata for a batch of jobs in a single API call.
    Returns a list of extraction dicts (one per job in batch).
    Automatically splits batch in half on JSON decode error for maximum resilience.
    """
    if not batch:
        return []

    prompt = build_batch_extraction_prompt(batch)
    close_client = False
    client = http_client
    if client is None:
        client = httpx.AsyncClient(timeout=120.0)
        close_client = True

    try:
        last_error = ""
        split = False
        for attempt in range(1, max_retries + 1):
            slot = await slot_pool.acquire_slot()
            if slot is None:
                raise QuotaExhausted("no AI slot available (daily quota used up or every model retired)")
            if on_slot_acquired:
                try:
                    on_slot_acquired(slot)
                except Exception:
                    pass
            try:
                batch_desc = f"{len(batch)} jobs (e.g. {batch[0].get('company', 'Unknown')})"
                logger.info(f"[{slot.name}] 🚀 Initiated batch AI extraction for {batch_desc} (Attempt {attempt}/{max_retries})")
                raw_text, usage, elapsed = await call_gemma_api(
                    prompt, slot, client, timeout=120.0, max_output_tokens=max_output_tokens
                )
                clean_text = strip_thought_and_code_fences(raw_text)

                # Search for JSON array [ ... ]
                match = re.search(r'\[\s*\{[\s\S]*\}\s*\]', clean_text)
                if not match:
                    match = re.search(r'\[\s*\{[\s\S]*\}\s*\]', raw_text)
                if not match:
                    match = re.search(r'\[[\s\S]*\]', clean_text)

                if not match:
                    raise ValueError(f"No JSON array found in response from {slot.name}")

                json_str = match.group(0)
                parsed_list = json.loads(json_str, strict=False)
                if not isinstance(parsed_list, list):
                    raise ValueError(f"Expected JSON array, got {type(parsed_list).__name__}")

                slot.strikes = 0
                slot_pool.report_success(slot, usage.get("in", 0), usage.get("out", 0), elapsed)

                # Map returned objects by batch_id
                id_map = {}
                unindexed = []
                for item in parsed_list:
                    if isinstance(item, dict):
                        item["_slot_used"] = slot.name
                        item["_tokens"] = usage
                        item["_elapsed_sec"] = elapsed
                        bid = item.get("batch_id")
                        if bid is not None and isinstance(bid, int):
                            id_map[bid] = item
                        else:
                            unindexed.append(item)

                # Reconstruct results corresponding to each job in batch
                results = []
                unindexed_idx = 0
                for idx in range(len(batch)):
                    if idx in id_map:
                        results.append(id_map[idx])
                    elif unindexed_idx < len(unindexed):
                        results.append(unindexed[unindexed_idx])
                        unindexed_idx += 1
                    else:
                        logger.warning(f"[{slot.name}] batch_id {idx} missing in model output array")
                        results.append({
                            "_slot_used": slot.name,
                            "_tokens": usage,
                            "_elapsed_sec": elapsed,
                        })
                return results

            except RateLimitException as rle:
                # Per-minute limits and 5xx: cool down, then reuse. A daily quota, or
                # 429s that keep coming, retire the slot for the run. acquire_slot does
                # the waiting, so no extra sleep here.
                last_error = str(rle)
                slot.strikes += rle.status_code == 429
                if rle.daily:
                    slot_pool.retire(slot, f"daily quota exhausted ({slot.total_requests} reqs this run)")
                elif slot.strikes >= MAX_429_STRIKES:
                    slot_pool.retire(slot, f"{slot.strikes} consecutive 429s")
                else:
                    slot_pool.report_cooldown(slot, retry_after=rle.retry_after, reason=str(rle))
                continue
            except ModelNotFound as e:
                last_error = str(e)
                slot_pool.retire_model(slot.model, f"model {slot.model} not found (404)")
                continue
            except KeyRejected as e:
                last_error = str(e)
                slot_pool.retire_key(slot.key, f"API key rejected: {e}")
                continue
            except (json.JSONDecodeError, ValueError) as jerr:
                slot.total_errors += 1
                last_error = str(jerr)
                logger.warning(f"[{slot.name}] JSON parse error in batch of {len(batch)}: {jerr}")
                # Resilient fallback: If batch > 1, split in half (after releasing this slot).
                if len(batch) > 1:
                    split = True
                    break
                await asyncio.sleep(1.0)
            except Exception as e:
                slot.total_errors += 1
                last_error = str(e)
                logger.warning(f"[{slot.name}] Extraction error (attempt {attempt}/{max_retries}): {e}")
                await asyncio.sleep(1.0)
            finally:
                slot_pool.release_slot(slot)

        if split:
            mid = len(batch) // 2
            logger.info(f"Splitting failed batch of {len(batch)} into {mid} and {len(batch) - mid}...")
            kw = dict(max_retries=max_retries, http_client=client, on_slot_acquired=on_slot_acquired, max_output_tokens=max_output_tokens)
            return (await extract_batch_metadata_async(batch[:mid], slot_pool, **kw)
                    + await extract_batch_metadata_async(batch[mid:], slot_pool, **kw))

        logger.error(f"[AI Extractor] Failed all {max_retries} attempts for batch of {len(batch)}. Last error: {last_error}")
        return [{} for _ in batch]
    finally:
        if close_client:
            await client.aclose()


async def extract_job_metadata_async(
    raw_description: str,
    title: str,
    company: str,
    slot_pool: SlotPool,
    max_retries: int = 5,
    http_client: Optional[httpx.AsyncClient] = None,
    on_slot_acquired: Optional[Callable[[GemmaSlot], None]] = None,
) -> Dict:
    """
    Extracts structured job metadata asynchronously using an available slot from the SlotPool.
    Automatically handles 429/503 rate limit & high demand failovers across other active slots.
    """
    if not raw_description or len(raw_description.strip()) < 50:
        return {}

    job = {
        "company": company,
        "title": title,
        "raw_description": raw_description,
    }
    results = await extract_batch_metadata_async(
        [job],
        slot_pool=slot_pool,
        max_retries=max_retries,
        http_client=http_client,
        on_slot_acquired=on_slot_acquired,
        max_output_tokens=8192,
    )
    return results[0] if results else {}


def extract_job_metadata(
    raw_description: str,
    title: str,
    company: str,
    preferred_cli: Optional[str] = None,
    slot_pool: Optional[SlotPool] = None,
) -> Dict:
    """
    Synchronous fallback wrapper for existing single-threaded callers.
    """
    pool = slot_pool or SlotPool()
    return asyncio.run(extract_job_metadata_async(raw_description, title, company, pool))
