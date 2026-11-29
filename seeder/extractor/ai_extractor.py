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
from datetime import datetime, timezone
from typing import Callable, Dict, List, Optional, Tuple

import httpx

from extractor.site_facts import known_line, merge_site_facts
from fetcher.jd_markdown import is_flat, repair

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
# Load (429 without a daily quota, 503) waits: cooldown backs off from the server's retry-after up to this many seconds.
MAX_LOAD_WAIT = 120.0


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


def _pacific_day() -> str:
    """Google's daily quotas reset at midnight Pacific."""
    from zoneinfo import ZoneInfo
    return datetime.now(ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d")


class UsageLedger:
    """Requests and tokens per (key, model) for the current Pacific day, kept in AI_USAGE_FILE so a restart or the next run knows what is
    already spent, and the ops dashboard can show it. Keys appear only as their last 6 characters. Unset AI_USAGE_FILE = in memory only.
    ponytail: one writer at a time (a second enrichment process would overwrite this file); add a lock file if two ever run together."""

    def __init__(self, path: Optional[str] = None):
        self.path = path if path is not None else os.getenv("AI_USAGE_FILE", "")
        self.day, self.slots = _pacific_day(), {}
        try:
            d = json.load(open(self.path)) if self.path else {}
            if d.get("day") == self.day:
                self.slots = d.get("slots", {})
        except Exception:
            pass

    def entry(self, slot) -> dict:
        if _pacific_day() != self.day:
            self.day, self.slots = _pacific_day(), {}
        return self.slots.setdefault(f"{slot.key[-6:]}|{slot.model}", {"requests": 0, "in_tokens": 0, "out_tokens": 0, "r429": 0, "jobs": 0})

    def save(self):
        if not self.path:
            return
        try:
            tmp = self.path + ".tmp"
            json.dump({"day": self.day, "updated_at": datetime.now(timezone.utc).isoformat(), "slots": self.slots}, open(tmp, "w"))
            os.replace(tmp, self.path)
        except Exception:
            pass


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
    window: list = field(default_factory=list)  # (monotonic time, input tokens) of requests in the last 60 s, for the per-minute token cap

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
        self.ledger = UsageLedger()
        self.day_cap = int(os.getenv("AI_DAILY_CAP", "490"))  # free tier: 500 requests per key and model per day; the margin covers the day boundary
        self.tpm_cap = int(os.getenv("AI_TPM_CAP", "225000"))  # free tier: 250K input tokens per minute; 10% headroom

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
                    if not slot.is_exhausted and self.ledger.entry(slot)["requests"] >= self.day_cap:
                        self.retire(slot, f"daily cap of {self.day_cap} requests reached")
                        continue
                    if not slot.is_cooling_down and not slot.lock.locked():
                        wait = self._tpm_wait(slot)
                        if wait > 0:
                            slot.cooldown_until = time.monotonic() + wait
                            continue
                        self._rr_index = (idx + 1) % total
                        await slot.lock.acquire()  # free and we hold the pool lock: no wait
                        return slot
                # A slot that is merely in use has remaining_cooldown 0.
                soonest = min(s.remaining_cooldown for s in live)
            left = deadline - time.monotonic()
            if soonest > left or left <= 0:
                return None
            await asyncio.sleep(min(max(soonest, 0.2), 1.0, left))

    def _tpm_wait(self, slot: GemmaSlot) -> float:
        """Seconds until one more request (sized like the last one) fits under the per-minute input-token cap; 0 when it fits now."""
        now = time.monotonic()
        slot.window = [(t, n) for t, n in slot.window if now - t < 60]
        est = slot.window[-1][1] if slot.window else 0
        if sum(n for _, n in slot.window) + est <= self.tpm_cap:
            return 0.0
        return max(0.5, 60 - (now - slot.window[0][0]))

    def note_request(self, slot: GemmaSlot):
        self.ledger.entry(slot)["requests"] += 1
        self.ledger.save()

    def note_429(self, slot: GemmaSlot):
        self.ledger.entry(slot)["r429"] += 1
        self.ledger.save()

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
        slot.window.append((time.monotonic(), in_tokens))
        e = self.ledger.entry(slot)
        e["in_tokens"] += in_tokens
        e["out_tokens"] += out_tokens
        self.ledger.save()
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
    finish = candidates[0].get("finishReason")
    if finish and finish != "STOP" or not raw_text:
        # An empty or cut-off reply is not a JSON problem: say why, so a split is not the only clue (finishReason, thinking tokens, what was blocked).
        logger.warning(
            f"[{slot.name}] reply finishReason={finish} chars={len(raw_text)} out={usage_meta.get('candidatesTokenCount')} "
            f"thoughts={usage_meta.get('thoughtsTokenCount')} in={usage_meta.get('promptTokenCount')} feedback={str(data.get('promptFeedback'))[:120]}"
        )
    usage = {
        "in": usage_meta.get("promptTokenCount", 0),
        "out": usage_meta.get("candidatesTokenCount", 0),
        "total": usage_meta.get("totalTokenCount", 0),
    }

    return raw_text, usage, elapsed


# ---- Enrichment v2 (docs/ENRICHMENT_V2.md) --------------------------------
SCHEMA_VERSION = 2
ENUMS = {
    "job_category": ("software_engineering data_ai devops_cloud qa_testing security it_support_infra product design "
                     "sales marketing customer_support operations finance hr legal consulting healthcare "
                     "core_engineering other").split(),
    # v1 values (junior, staff, principal) stay valid beside the v2 ones.
    "seniority": "intern entry junior mid senior staff principal lead manager director executive".split(),
    "role_type": ["individual_contributor", "people_manager"],
    "employment_type": ["full_time", "part_time", "contract", "internship", "temporary"],
    "remote_policy": ["onsite", "hybrid", "remote"],
    "salary_period": ["year", "month", "hour"],
    "shift": ["day", "night", "rotational", "us_hours", "uk_hours"],
    "degree_required": "none diploma associates bachelors masters phd".split(),
}
INT_FIELDS = ("yoe_min", "yoe_max", "notice_period_days")
NUM_FIELDS = ("salary_min", "salary_max", "travel_percentage")
BOOL_FIELDS = ("is_expired", "visa_sponsorship", "has_equity", "clearance_required")
# field -> (max items, max chars per item)
LIST_FIELDS = {"tech_stack": (20, 60), "required_skills": (15, 80), "cities": (10, 60), "degree_fields": (8, 80),
               "certifications_required": (10, 100), "benefits": (12, 100)}
STR_FIELDS = {"core_title": 100, "requirements_summary": 300}
KEY_POINTS = (5, 120)


def key_points_enabled() -> bool:
    return os.getenv("ENRICH_KEY_POINTS") == "1"


def _enum(v, allowed):
    v = re.sub(r"[\s_-]+", "", v.lower()) if isinstance(v, str) else None
    return next((a for a in allowed if a.replace("_", "") == v), None)


def _int(v):
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(f) if f == f and abs(f) < 1e12 and f >= 0 else None


def _num(v):
    i = _int(v)
    if i is None:
        return None
    f = float(v)
    return int(f) if f == int(f) else round(f, 2)


def _bool(v):
    if isinstance(v, bool):
        return v
    return {"true": True, "false": False}.get(v.strip().lower()) if isinstance(v, str) else None


def _str(v, limit):
    if not isinstance(v, str):
        return None
    v = " ".join(v.replace("\x00", "").split())
    return v[:limit].rstrip() or None


def _list(v, cap):
    n, limit = cap
    if isinstance(v, str):
        v = [v]
    out, seen = [], set()
    for x in v if isinstance(v, list) else []:
        s = _str(x, limit) if isinstance(x, str) else (str(x) if isinstance(x, (int, float)) and not isinstance(x, bool) else None)
        if s and s.lower() not in seen:
            seen.add(s.lower())
            out.append(s)
    return out[:n]


HINT_MAX, HINT_AT_CHARS = 40, 80


def normalize_format_hints(v) -> List[Dict]:
    """Untrusted model hints -> at most 40 {"at", "kind"} dicts; malformed entries are dropped."""
    out = []
    for h in v if isinstance(v, list) else []:
        at = h.get("at") if isinstance(h, dict) else None
        kind = h.get("kind") if isinstance(h, dict) else None
        kind = kind.strip().lower() if isinstance(kind, str) else None
        if isinstance(at, str) and kind in ("heading", "bullet", "para") and at.strip() and len(at) <= HINT_AT_CHARS:
            out.append({"at": at.strip(), "kind": kind})
    return out[:HINT_MAX]


def normalize_metadata(raw, model: str = "", key_points: Optional[bool] = None, now: Optional[datetime] = None,
                       site: Optional[Dict] = None) -> Dict:
    """Untrusted model output -> a v2 structured_metadata dict (only contract keys, valid types).
    Returns {} when `raw` is not a dict or carries no contract key at all (a failed answer).
    `site` (extractor.site_facts.site_facts) overrides the model for the keys the job site stated and
    records them as `site_fields`."""
    if not isinstance(raw, dict):
        return {}
    want_kp = key_points_enabled() if key_points is None else key_points
    m: Dict = {}
    for k, allowed in ENUMS.items():
        m[k] = _enum(raw.get(k), allowed)
    for k in INT_FIELDS:
        m[k] = _int(raw.get(k))
    for k in NUM_FIELDS:
        m[k] = _num(raw.get(k))
    for k in BOOL_FIELDS:
        m[k] = _bool(raw.get(k))
    m["is_expired"] = bool(m["is_expired"])
    for k, cap in LIST_FIELDS.items():
        m[k] = _list(raw.get(k), cap)
    for k, limit in STR_FIELDS.items():
        m[k] = _str(raw.get(k), limit)
    cc, cur = raw.get("location_country"), raw.get("currency")
    m["location_country"] = cc.strip().upper() if isinstance(cc, str) and re.fullmatch(r"[A-Za-z]{2}", cc.strip()) else None
    m["currency"] = cur.strip().upper() if isinstance(cur, str) and re.fullmatch(r"[A-Za-z]{3}", cur.strip()) else None
    if want_kp:
        m["key_points"] = _list(raw.get("key_points"), KEY_POINTS)[:KEY_POINTS[0]]
    if not any(raw.get(k) not in (None, "", [], {}, False) for k in m):
        return {}  # a truncated answer such as {"batch_id": 0}
    hints = normalize_format_hints(raw.get("format_hints"))
    if hints:
        m["format_hints"] = hints  # seeder-local: applied to cleaned_description, never pushed
    m["schema_version"] = SCHEMA_VERSION
    m["enriched_at"] = (now or datetime.now(timezone.utc)).isoformat()
    m["enrich_model"] = model
    return merge_site_facts(m, site)


# Evidence-based rules (v1 audit of 29,706 rows: 99.6% had a yoe_min though 21% of JDs
# never mention years; 68% carried a currency with no salary figure).
_RULES = """Rules: null/[] is correct when the posting does not say it; a guess is worse than null.
- yoe_min/yoe_max: only from an explicit years-of-experience statement, copying its numbers ("3+ years" = 3/null). Never infer from title or seniority.
- salary_*: only an explicit pay figure, else salary_*, currency, salary_period all null. Never guess a currency from company or country. Rupees/INR/Rs/LPA/lakh/crore = INR.
- benefits/has_equity: only what the posting lists.
- Enum fields take exactly one listed value, else null."""

_SPEC = """Keys (all required):
is_expired bool: true only if the text says the job is closed/filled/expired (not for errors, access denied or scraper blocks)
core_title: role name only, no level/team/location/req code ("Senior SDE II - Payments (Bangalore)" = "Software Engineer")
job_category: {job_category}
seniority: {seniority}
role_type: individual_contributor|people_manager
yoe_min, yoe_max: int|null
tech_stack: [languages, frameworks, tools, platforms] max 20
required_skills: [non-tool skills] max 15
employment_type: {employment_type}
remote_policy: onsite|hybrid|remote
cities: [canonical names: Bengaluru, Gurugram, Mumbai, Chennai]
location_country: ISO-2
salary_min, salary_max: number as stated; currency: ISO-4217; salary_period: year|month|hour
notice_period_days: int ("immediate joiners" = 0)
shift: {shift}
degree_required: {degree_required}
degree_fields: ["B.E./B.Tech in CS/IT" = ["Computer Science","Information Technology"]]
certifications_required, benefits: [string]
travel_percentage: number; visa_sponsorship, has_equity, clearance_required: bool
requirements_summary: 1-2 factual sentences, max 300 chars, plain text{kp}"""


def _spec() -> str:
    kp = "\nkey_points: [3-5 facts about the role, max 120 chars each]" if key_points_enabled() else ""
    return _SPEC.format(kp=kp, **{k: "|".join(v) for k, v in ENUMS.items()})


_EXAMPLE = ('{"is_expired":false,"core_title":"Software Engineer","job_category":"software_engineering",'
            '"seniority":"mid","role_type":"individual_contributor","yoe_min":3,"yoe_max":null,'
            '"tech_stack":["Python"],"required_skills":["API Design"],"employment_type":"full_time",'
            '"remote_policy":"hybrid","cities":["Bengaluru"],"location_country":"IN","salary_min":null,'
            '"salary_max":null,"currency":null,"salary_period":null,"notice_period_days":null,"shift":null,'
            '"degree_required":"bachelors","degree_fields":["Computer Science"],"certifications_required":[],'
            '"benefits":[],"travel_percentage":null,"visa_sponsorship":null,"has_equity":null,'
            '"clearance_required":null,"requirements_summary":"3+ years of Python; B.Tech in CS."%s}')


def _example() -> str:
    return _EXAMPLE % (',"key_points":["Builds payment APIs","Hybrid in Bengaluru"]' if key_points_enabled() else "")


def build_extraction_prompt(company: str, title: str, raw_description: str) -> str:
    return f"""Extract job facts as ONE JSON object only (start with '{{', no prose, no code fences). Never rewrite or reproduce the description.
{_spec()}
{_RULES}
Example: {_example()}

Company: {company}
Title: {title}
Description:
{raw_description[:10000]}

JSON:"""


_SITE_RULE = ('\nA posting with a "Site facts" line: those values come from the job site and are final. Leave exactly those keys '
              'out of its object (tech_stack/required_skills: add only skills not listed there).')

_HINTS_RULE = ('\nPostings marked NEEDS_HINTS also get "format_hints": up to 40 {"at": first 3-8 words of a line, '
               'copied EXACTLY from its Description, "kind": "heading"|"bullet"|"para"}, in text order. Other postings omit it.')


def build_batch_extraction_prompt(batch: List[Dict]) -> str:
    items = []
    for j in batch:
        text = (j.get('raw_description') or j.get('description') or '')[:8000].strip()
        rep = repair(text)
        items.append((rep, True) if is_flat(rep) else (text, False))  # hints must match the repaired text
    postings = "\n---\n".join(
        f"### POSTING [batch_id={i}]{' NEEDS_HINTS' if flat else ''}\nCompany: {j.get('company', 'Unknown')}\nTitle: {j.get('title', 'Unknown')}\n"
        f"{'Site facts: ' + known_line(j['site_facts']) + chr(10) if j.get('site_facts') else ''}"
        f"Description:\n{text}\n"
        for i, (j, (text, flat)) in enumerate(zip(batch, items))
    )
    return f"""Extract job facts for each of the {len(batch)} postings below. Output ONLY a JSON array of exactly {len(batch)} objects (start with '[', no prose, no code fences). Each object has "batch_id" (the integer from its posting) plus the keys below. Never rewrite or reproduce descriptions.{_HINTS_RULE if any(f for _, f in items) else ''}{_SITE_RULE if any(j.get('site_facts') for j in batch) else ''}
{_spec()}
{_RULES}
Example item: {_example()[:-1]},"batch_id":0}}

{postings}

JSON array:"""


def _json_items(text: str):
    """Model text -> list of candidate dicts. Accepts a bare array, a wrapper object holding an
    array ({"results": [...]}), or a lone object. Raises ValueError when nothing parses."""
    for cand in (text, *(m.group(0) for m in (re.search(r"\[[\s\S]*\]", text), re.search(r"\{[\s\S]*\}", text)) if m)):
        try:
            data = json.loads(cand, strict=False)
        except ValueError:
            continue
        if isinstance(data, dict):
            data = next((v for v in data.values() if isinstance(v, list)), [data])
        if isinstance(data, list):
            return data
    partial = _partial_items(text)
    if partial:
        return partial
    raise ValueError("No JSON found in model response")


def _partial_items(text: str) -> list:
    """The complete objects at the front of a JSON array whose tail is broken (a stray quote, a cut-off reply):
    a 115-job reply with one bad item still yields the other 114, and only the missing jobs are asked for again."""
    start = text.find("[")
    if start < 0:
        return []
    dec, i, out = json.JSONDecoder(strict=False), start + 1, []
    while i < len(text):
        while i < len(text) and text[i] in " \t\r\n,":
            i += 1
        if i >= len(text) or text[i] != "{":
            break
        try:
            obj, i = dec.raw_decode(text, i)
        except ValueError:
            break
        out.append(obj)
    return out


def map_batch_results(items: list, n: int) -> List[Dict]:
    """Maps parsed items back to the n postings by batch_id. Items without a usable batch_id are
    used positionally only when none has one and the count matches. A bad item yields {}."""
    by_id: Dict[int, Dict] = {}
    for it in items:
        if not isinstance(it, dict):
            continue
        bid = it.get("batch_id")
        if isinstance(bid, str) and bid.strip().isdigit():
            bid = int(bid)
        if isinstance(bid, int) and not isinstance(bid, bool) and 0 <= bid < n:
            by_id.setdefault(bid, it)
    if not by_id and len(items) == n:
        return [it if isinstance(it, dict) else {} for it in items]
    return [by_id.get(i, {}) for i in range(n)]


def request_timeout() -> float:
    return float(os.getenv("AI_REQUEST_TIMEOUT", "180"))


def default_batch_size() -> int:
    return max(1, int(os.getenv("AI_BATCH_SIZE", "8")))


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
        client = httpx.AsyncClient(timeout=request_timeout())
        close_client = True

    try:
        last_error = ""
        split = False
        # Load responses wait and do not spend the batch's attempts; only real failures do, and the batch gets a time budget.
        deadline = time.monotonic() + float(os.getenv("AI_BATCH_DEADLINE", "1800"))
        attempt = 0
        failures = 0
        while failures < max_retries and time.monotonic() < deadline:
            attempt += 1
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
                logger.info(f"[{slot.name}] 🚀 Initiated batch AI extraction for {batch_desc} (Attempt {attempt}, failures {failures}/{max_retries})")
                slot_pool.note_request(slot)
                raw_text, usage, elapsed = await call_gemma_api(
                    prompt, slot, client, timeout=request_timeout(), max_output_tokens=max_output_tokens
                )
                clean_text = strip_thought_and_code_fences(raw_text)

                parsed_list = _json_items(clean_text or raw_text)

                slot.strikes = 0
                slot_pool.report_success(slot, usage.get("in", 0), usage.get("out", 0), elapsed)
                slot_pool.ledger.entry(slot)["jobs"] += len(batch)

                results = []
                for item, job in zip(map_batch_results(parsed_list, len(batch)), batch):
                    meta = normalize_metadata(item, model=slot.model, site=job.get("site_facts"))
                    if not meta:
                        logger.warning(f"[{slot.name}] unusable item in batch output")
                    meta.update(_slot_used=slot.name, _tokens=usage, _elapsed_sec=elapsed)
                    results.append(meta)
                # A reply that only partly parsed leaves some postings without metadata: ask again for just those.
                missing = [i for i, m in enumerate(results) if not m.get("core_title") and not m.get("job_category")]
                if missing and len(missing) < len(batch):
                    logger.info(f"{len(missing)} of {len(batch)} postings missing from the reply; asking again for only those")
                    again = await extract_batch_metadata_async(
                        [batch[i] for i in missing], slot_pool, max_retries=max_retries, http_client=client,
                        on_slot_acquired=on_slot_acquired, max_output_tokens=max_output_tokens)
                    for i, m in zip(missing, again):
                        results[i] = m
                return results

            except RateLimitException as rle:
                # Per-minute limits and 5xx: cool down, then reuse. A daily quota, or
                # 429s that keep coming, retire the slot for the run. acquire_slot does
                # the waiting, so no extra sleep here.
                last_error = str(rle)
                slot.strikes += rle.status_code == 429
                if rle.status_code == 429:
                    slot_pool.note_429(slot)
                if rle.daily:
                    slot_pool.retire(slot, f"daily quota exhausted ({slot.total_requests} reqs this run)")
                else:
                    # High load is not a dead key: wait longer after each consecutive answer, and keep the key.
                    wait = min(rle.retry_after * (2 ** max(0, slot.strikes - 1)), MAX_LOAD_WAIT)
                    slot_pool.report_cooldown(slot, retry_after=wait, reason=str(rle))
                continue
            except ModelNotFound as e:
                last_error = str(e)
                failures += 1
                slot_pool.retire_model(slot.model, f"model {slot.model} not found (404)")
                continue
            except KeyRejected as e:
                last_error = str(e)
                failures += 1
                slot_pool.retire_key(slot.key, f"API key rejected: {e}")
                continue
            except (json.JSONDecodeError, ValueError) as jerr:
                slot.total_errors += 1
                failures += 1
                last_error = str(jerr)
                head = raw_text[:150].replace("\n", " ") if "raw_text" in locals() else ""
                logger.warning(f"[{slot.name}] JSON parse error in batch of {len(batch)}: {jerr} | reply starts: {head!r}")
                # Resilient fallback: If batch > 1, split in half (after releasing this slot).
                if len(batch) > 1:
                    split = True
                    break
                await asyncio.sleep(1.0)
            except Exception as e:
                slot.total_errors += 1
                failures += 1
                last_error = str(e)
                logger.warning(f"[{slot.name}] Extraction error (attempt {attempt}, failures {failures}/{max_retries}): {e}")
                await asyncio.sleep(1.0)
            finally:
                slot_pool.release_slot(slot)

        if split:
            mid = len(batch) // 2
            logger.info(f"Splitting failed batch of {len(batch)} into {mid} and {len(batch) - mid}...")
            kw = dict(max_retries=max_retries, http_client=client, on_slot_acquired=on_slot_acquired, max_output_tokens=max_output_tokens)
            return (await extract_batch_metadata_async(batch[:mid], slot_pool, **kw)
                    + await extract_batch_metadata_async(batch[mid:], slot_pool, **kw))

        logger.error(f"[AI Extractor] Gave up on batch of {len(batch)} after {attempt} attempts ({failures} failures). Last error: {last_error}")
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
