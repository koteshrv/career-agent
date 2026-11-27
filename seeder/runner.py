#!/usr/bin/env python3
"""
runner.py — User 0 Genesis Seeder Engine for career-agent-seeder

Supports a decoupled Two-Stage Pipeline:
  Stage 1 (--fetch-only): High-speed board discovery & JD fetching (Fast HTTP + Playwright)
                         persisting raw JDs into local SQLite cache (.data/seeder.db) with 0 AI calls.
  Stage 2 (--enrich-only): Parallel AI extraction across Google AI Studio Gemma models
                          (gemma-4-31b-it + gemma-4-26b-a4b-it) using multi-key SlotPool.
  Default: End-to-end execution of both stages.
"""

import argparse
import asyncio
import hashlib
import json
import logging
import os
import random
import re
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set
from urllib.parse import urlparse

import httpx

from database.db import (
    apply_jd_requests,
    bump_enrich_attempts,
    company_presence_map,
    count_jobs_for_enrichment,
    get_db_stats,
    get_existing_fingerprints,
    get_jobs_for_enrichment,
    get_company_jd_samples,
    get_job_text,
    get_jobs_to_refetch,
    get_company_runs,
    get_known_fingerprints,
    get_unpushed_jobs,
    iter_jobs_for_enrichment,
    flag_not_a_job,
    get_unsynced_closures,
    get_unsynced_sightings,
    init_db,
    jd_hash,
    mark_pushed,
    mark_verified_synced,
    normalize_title,
    promote_listed,
    prune_raw,
    record_company_run,
    record_company_sightings,
    record_crawl_run,
    retier_open_rows,
    save_listed_jobs,
    upsert_job,
)
from database import pg
from database.geo import india_gate, infer_country, jd_tier
from extractor.ai_extractor import (
    QuotaExhausted,
    SlotPool,
    extract_batch_metadata_async,
    extract_job_metadata_async,
)
from fetcher.host_limits import limits_for
from fetcher.jd_fetcher import (
    FETCH_CONFIG,
    clean_jd_text,
    compute_job_fingerprint,
    failure_kind,
    fetch_jd_two_tier,
    html_fragment_to_text,
    is_http_failed,
    throttled_seconds,
)
from fetcher.jd_quality import CAP as DESCRIPTION_CAP

try:
    from fetcher.jd_quality import assess
except ImportError:  # jd_quality not present: keep the old rule (>= 100 chars is usable)
    def assess(text: str, title: str = "", company: str = "") -> Dict:
        n = len((text or "").strip())
        return {"ok": n >= 100, "reason": None if n >= 100 else "too_short", "closed": False, "chars": n}


def build_slot_pool(api_keys: Optional[List[str]] = None) -> SlotPool:
    """The one place the runner builds its SlotPool (models: GEMINI_MODELS env, see ai_extractor)."""
    return SlotPool(api_keys=api_keys)


# Fields that make an extraction worth storing. Any non-bookkeeping key used to
# count, so a truncated answer like {"cleaned_description": "...", "batch_id": 0}
# was written as status='enriched' with structured_metadata = {} — 237 such rows
# exist in seeder.db, 234 of them already pushed and unreachable, because the
# enrichment queue only looks at status='fetched'.
METADATA_FIELDS = ("seniority", "yoe_min", "tech_stack", "required_skills", "remote_policy", "job_category", "core_title")


def has_metadata(extraction: Dict) -> bool:
    """True when the AI returned at least one field we actually use."""
    extraction = extraction or {}
    meta = extraction.get("structured_metadata") or extraction
    if not isinstance(meta, dict):
        return False
    return any(meta.get(k) not in (None, "", [], {}) for k in METADATA_FIELDS)


def save_fetch_result(session_factory, job: Dict, text: Optional[str], liveness: str,
                      extra: Optional[Dict] = None) -> str:
    """
    Stores one fetch outcome per the fetch contract and returns "ok" or the
    failure reason: active -> 'fetched'; expired -> 'expired'; anything else
    (blocked, bad:<reason>, uncertain) -> 'discovered' + fetch_error, which
    upsert_job turns into 'failed' after too many attempts. `extra` (raw payload,
    JSON-LD dates, inferred_from) is passed through to upsert_job, minus the raw
    payload of a closed posting.
    """
    rec = {
        "fingerprint": job["fingerprint"],
        "company": job.get("company", "Unknown"),
        "title": job.get("title", "Unknown"),
        "url": job.get("url", ""),
        "location": job.get("location", "Unknown"),
        "ats_provider": job.get("provider") or job.get("ats_provider"),
        "jd_tier": job.get("jd_tier"),
    }
    rec.update(extra or {})
    if liveness == "active" and text:
        rec.update(raw_description=text, status="fetched")
        liveness = "ok"
    elif liveness == "expired":
        rec.pop("raw", None)
        rec.update(raw_description="", status="expired")
    else:
        liveness = liveness or "uncertain"
        rec.update(status="discovered", fetch_error=liveness)
    upsert_job(session_factory, rec)
    return liveness

# Initialize dedicated timestamped log file + clean console
LOGS_DIR = Path(".data/logs")
LOGS_DIR.mkdir(parents=True, exist_ok=True)
_start_ts = datetime.now().strftime("%Y%m%d_%H%M%S")
_log_file = (LOGS_DIR / f"seeder_{_start_ts}.log").resolve()  # absolute: the path is printed for the operator

_file_handler = logging.FileHandler(_log_file, encoding="utf-8")
_file_handler.setLevel(logging.DEBUG)
_file_handler.setFormatter(logging.Formatter("%(asctime)s | %(levelname)-8s | [%(name)s] %(message)s"))

_console_handler = logging.StreamHandler(sys.stderr)
_console_handler.setLevel(logging.CRITICAL)  # Keep terminal output clean for LiveDashboard
_console_handler.setFormatter(logging.Formatter("%(asctime)s | %(levelname)-8s | [%(name)s] %(message)s"))

_root_logger = logging.getLogger()
_root_logger.setLevel(logging.INFO)
_root_logger.handlers = [_file_handler, _console_handler]

logger = logging.getLogger("seeder")


def _report(msg: str) -> None:
    """
    Logs a line and also puts it on stdout. The console log handler is pinned to
    CRITICAL so the live dashboard stays readable, which otherwise leaves the
    quiet modes (--sync-only, --refetch, --enrich-only) printing nothing at all
    and looking like they no-opped. Only end-of-run summaries use this; the
    noisy per-job logging stays in the log file.
    """
    logger.info(msg)
    print(msg, flush=True)


def _sync_summary(result: Dict[str, int]) -> str:
    return (
        "Sync: " + ", ".join(f"{k}={v}" for k, v in result.items())
        + f" | log: {_log_file}"
    )
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


def interleave_by_domain(jobs: List[Dict]) -> List[Dict]:
    """
    Groups jobs by employer domain/company and interleaves them in round-robin order.
    Ensures adjacent jobs in the queue belong to different domains, so concurrent workers
    never hammer the same server simultaneously.
    """
    from collections import defaultdict, deque
    grouped: Dict[str, deque] = defaultdict(deque)
    for j in jobs:
        domain = urlparse(j.get("url", "")).netloc.lower() or j.get("company", "default")
        grouped[domain].append(j)

    interleaved = []
    while grouped:
        for domain in list(grouped.keys()):
            interleaved.append(grouped[domain].popleft())
            if not grouped[domain]:
                del grouped[domain]
    return interleaved


# ---------------------------------------------------------------------------
# Fetch-queue priority: newest first, India and tech titles first, with an aging
# term so a row that keeps losing to fresher ones still rises. (No per-user
# profile signal exists in the seeder, so none is used.)
# ---------------------------------------------------------------------------
_TECH_TITLE_RE = re.compile(
    r"\b(?:software|developer|programmer|engineer(?:ing)?|sde|sre|devops|data|machine learning|ml|ai|llm"
    r"|cloud|back[- ]?end|front[- ]?end|full[- ]?stack|python|java|golang|android|ios|mobile|web|qa|test(?:ing)?"
    r"|security|cyber|network|infrastructure|platform|architect|analytics|scientist|product manager)\b", re.I)
PRIORITY_AGING_DAYS = float(os.environ.get("SEEDER_PRIORITY_AGING_DAYS", "7"))


def _as_dt(value) -> Optional[datetime]:
    """postedAt epoch ms, an ISO string or a datetime -> aware UTC datetime."""
    if isinstance(value, (int, float)) and value > 0:
        return datetime.fromtimestamp(value / 1000, timezone.utc)
    if isinstance(value, str) and value.strip():
        try:
            value = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return None


def fetch_priority(job: Dict, now: Optional[datetime] = None) -> float:
    """
    Higher is fetched sooner. recency 0-2 (posted <= 3 d: 2, <= 14 d: 1, unknown: 1),
    JD tier 1 (India, remote open to India) +2, tier 2 (target country, or a
    location we cannot place) +1, tech title +1, aging + days since the row was
    last touched / PRIORITY_AGING_DAYS (capped at 3; new discoveries have none).
    """
    now = now or datetime.now(timezone.utc)
    posted = _as_dt(job.get("postedAt") or job.get("date_posted") or job.get("created_at"))
    age = (now - posted).total_seconds() / 86400 if posted else None
    score = 1.0 if age is None else 2.0 if age <= 3 else 1.0 if age <= 14 else 0.0
    tier = job.get("jd_tier") or jd_tier(job.get("location"), target_countries())
    score += {1: 2, 2: 1}.get(tier, 0)
    if _TECH_TITLE_RE.search(job.get("title") or ""):
        score += 1
    touched = _as_dt(job.get("updated_at"))
    if touched and PRIORITY_AGING_DAYS > 0:
        score += min(max(0.0, (now - touched).total_seconds() / 86400) / PRIORITY_AGING_DAYS, 3.0)
    return score


# ---------------------------------------------------------------------------
# JD tiers. Listings are always crawled completely; JD fetch + AI follow
# database.geo.jd_tier: tier 1 (India, remote open to India) and tier 2 (the
# countries users target) at discovery, tier 3 only on request.
# ---------------------------------------------------------------------------
_TARGET_FILE = Path(__file__).resolve().parent / "config" / "target_countries.json"
_target_countries: Optional[Set[str]] = None


def _internal_get(path: str, api_url: Optional[str]):
    """
    GET {api_url}{path} with the node key, or None when the endpoint does not exist
    yet (404), is unreachable, or no api_url/NODE_API_KEY is configured. The seeder
    must keep working before the hosted API ships these endpoints.
    """
    key = (os.environ.get("NODE_API_KEY") or os.environ.get("CAREERAGENT_API_KEY") or "").strip()
    if not api_url or not key:
        return None
    try:
        r = httpx.get(f"{api_url.rstrip('/')}{path}", headers={"x-api-key": key}, timeout=10)
        if r.status_code == 404:
            return None
        r.raise_for_status()
        return r.json()
    except Exception as e:
        logger.debug(f"{path} unavailable: {e}")
        return None


def target_countries(api_url: Optional[str] = None, refresh: bool = False) -> Set[str]:
    """
    ISO country (or region: EU, EMEA, ...) codes users target, for JD tier 2:
    SEEDER_TARGET_COUNTRIES (comma-separated) wins; else the hosted API's
    GET /v1/internal/target-countries (the users' open_to.relocate_countries);
    else config/target_countries.json. Cached for the process.
    """
    global _target_countries
    if _target_countries is not None and not refresh:
        return _target_countries
    env = os.environ.get("SEEDER_TARGET_COUNTRIES", "").strip()
    codes = None
    if env:
        codes = env.split(",")
    else:
        # TODO(hosted API): ship GET /v1/internal/target-countries -> {"countries": ["US", ...]}
        # aggregated from users' open_to.relocate_countries. Until then it 404s and the file is used.
        data = _internal_get("/v1/internal/target-countries", api_url)
        if isinstance(data, dict):
            data = data.get("countries")
        if isinstance(data, list) and data:
            codes = data
    if codes is None:
        try:
            codes = json.loads(_TARGET_FILE.read_text())
            codes = codes.get("countries", []) if isinstance(codes, dict) else codes
        except Exception:
            codes = []
    _target_countries = {str(c).strip().upper() for c in codes if str(c).strip()}
    return _target_countries


def remote_jd_requests(api_url: Optional[str]) -> List[str]:
    """
    Fingerprints the hosted API wants fetched now (a user opened a tier-3 listing).
    TODO(hosted API): ship GET /v1/internal/jd-requests -> {"requests": [{"fingerprint"|"url": ...}]};
    it 404s until then. Local requests go in the jd_requests table (database.db.add_jd_requests).
    """
    data = _internal_get("/v1/internal/jd-requests", api_url)
    if isinstance(data, dict):
        data = data.get("requests")
    out = []
    for r in data if isinstance(data, list) else []:
        if isinstance(r, str):
            out.append(r)
        elif isinstance(r, dict) and (r.get("fingerprint") or r.get("url")):
            out.append(r.get("fingerprint") or compute_job_fingerprint(r["url"]))
    return out


def split_by_tier(session_factory, jobs: List[Dict]) -> List[Dict]:
    """
    Sets each job's jd_tier (the India gate on its location, with the company's
    presence in India over its stored rows and these listings) and returns the ones
    to fetch. A tier-3 job never seen before is stored as a 'listed' row instead (no
    fetch, no AI, no push); one already stored (requeued by a request) is fetched as before.
    """
    targets = target_countries()
    presence = company_presence_map(session_factory, {j.get("company") for j in jobs},
                                    [(j.get("company"), j.get("location")) for j in jobs])
    for j in jobs:
        j["company_has_india"], j["company_india_only"] = presence.get(j.get("company"), (False, False))
        j["jd_tier"] = jd_tier(j.get("location"), targets, None, None, j["company_has_india"], j["company_india_only"])
    tier3 = [j for j in jobs if j["jd_tier"] == 3]
    if not tier3:
        return jobs
    known = get_known_fingerprints(session_factory, [j["fingerprint"] for j in tier3])
    listed = [j for j in tier3 if j["fingerprint"] not in known]
    if listed:
        save_listed_jobs(session_factory, listed)
        logger.info(f"JD tiers: {len(listed)} new tier-3 listings stored as 'listed' (fetched only on request).")
    skip = {j["fingerprint"] for j in listed}
    return [j for j in jobs if j["fingerprint"] not in skip]


def order_fetch_queue(jobs: List[Dict], now: Optional[datetime] = None) -> List[Dict]:
    """
    Priority bands (int(fetch_priority)), highest first; inside a band the higher
    score goes first and domains are round-robined (interleave_by_domain), so a
    band full of one host still cannot park every worker on its semaphore.
    """
    from itertools import groupby
    now = now or datetime.now(timezone.utc)
    ranked = sorted(((fetch_priority(j, now), j) for j in jobs), key=lambda t: -t[0])
    out: List[Dict] = []
    for _, band in groupby(ranked, key=lambda t: int(t[0])):
        out.extend(interleave_by_domain([j for _, j in band]))
    return out


class SlotSampler:
    """
    Evergreen-slot sampling, OFF unless SEEDER_SLOT_SAMPLE=1. When the first
    SEEDER_SLOT_SAMPLE_K (3) fetched JDs for one company + normalize_title(title)
    are byte-identical, later reqs in that slot copy the JD instead of being
    fetched, with seeded_jobs.inferred_from = the source row's id.

    Revert (all inferred rows go back to the refetch queue):
        UPDATE seeded_jobs SET status = 'discovered', raw_description = NULL, cleaned_description = NULL,
               structured_metadata = NULL, pushed_at = NULL, fetch_attempts = 0, inferred_from = NULL
        WHERE inferred_from IS NOT NULL;
    then `python runner.py --refetch`.
    """

    def __init__(self, session_factory, k: int = 3):
        self.sf, self.k = session_factory, max(1, k)
        self.groups: Dict[str, Dict[str, List]] = {}  # company -> title key -> [(jd_hash, fingerprint)]
        self._lock = asyncio.Lock()

    async def _company(self, company: str) -> Dict[str, List]:
        if company not in self.groups:
            async with self._lock:  # ponytail: one global load lock; per-company locks if loads stall workers
                if company not in self.groups:
                    self.groups[company] = await asyncio.to_thread(get_company_jd_samples, self.sf, company, self.k)
        return self.groups[company]

    async def infer(self, job: Dict):
        """(source_id, text) when this job's slot is evergreen, else None."""
        key = normalize_title(job.get("title"))
        if not key:
            return None
        group = (await self._company(job.get("company", ""))).get(key, [])
        if len(group) < self.k or len({h for h, _ in group}) != 1:
            return None
        src = await asyncio.to_thread(get_job_text, self.sf, group[0][1])
        if not src or not src[1] or jd_hash(src[1]) != group[0][0]:
            return None
        return src

    def record(self, job: Dict, text: str) -> None:
        """A JD this run really fetched: one of the slot's first k samples."""
        groups = self.groups.get(job.get("company", ""))
        key = normalize_title(job.get("title"))
        if groups is not None and key:
            group = groups.setdefault(key, [])
            if len(group) < self.k:
                group.append((jd_hash(text), job["fingerprint"]))


def make_slot_sampler(session_factory) -> Optional[SlotSampler]:
    if os.environ.get("SEEDER_SLOT_SAMPLE", "0") != "1":
        return None
    return SlotSampler(session_factory, _env_int("SEEDER_SLOT_SAMPLE_K", 3))


@dataclass
class CompanyMetric:
    company: str
    jobs_discovered: int = 0
    jobs_fetched: int = 0
    jobs_enriched: int = 0
    jobs_failed: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    total_tokens: int = 0
    durations: List[float] = field(default_factory=list)
    fetch_reasons: Dict[str, int] = field(default_factory=dict)  # failed fetches by reason

    @property
    def avg_duration(self) -> float:
        return sum(self.durations) / len(self.durations) if self.durations else 0.0


class MetricsCollector:
    """
    Thread-safe / async telemetry aggregator across all pipeline phases.
    Structured for straightforward Prometheus, OpenTelemetry, or custom export.
    """
    def __init__(self):
        self.companies: Dict[str, CompanyMetric] = {}
        self._lock = asyncio.Lock()
        self.start_time = time.perf_counter()

    def get_or_create(self, company: str) -> CompanyMetric:
        if company not in self.companies:
            self.companies[company] = CompanyMetric(company=company)
        return self.companies[company]

    async def record_discovery(self, company: str, count: int):
        async with self._lock:
            m = self.get_or_create(company)
            m.jobs_discovered += count

    async def record_fetch(self, company: str, success: bool, duration: float, reason: str = "failed"):
        async with self._lock:
            m = self.get_or_create(company)
            if success:
                m.jobs_fetched += 1
            else:
                m.jobs_failed += 1
                m.fetch_reasons[reason] = m.fetch_reasons.get(reason, 0) + 1

    async def record_enrichment(self, company: str, tokens: Dict[str, int], duration: float, success: bool, count: int = 1):
        async with self._lock:
            m = self.get_or_create(company)
            if success:
                m.jobs_enriched += count
                in_tok = tokens.get("in", 0)
                out_tok = tokens.get("out", 0)
                tot_tok = tokens.get("total", in_tok + out_tok)
                m.tokens_in += in_tok
                m.tokens_out += out_tok
                m.total_tokens += tot_tok
                m.durations.append(duration)
            else:
                m.jobs_failed += count


class LiveDashboard:
    """
    Real-time in-place terminal status board for multi-worker pipelines.
    - In interactive TTY: redraws N worker lines in-place without scrolling or line-wrapping.
    - In non-TTY (Docker daemon logs / pipes): emits clean heartbeat summaries every 2.5s.
    """
    def __init__(self, title: str, num_workers: int, total_items: int):
        self.title = title
        self.num_workers = max(1, num_workers)
        self.total_items = total_items
        self.is_tty = sys.stdout.isatty()
        self.worker_lines = ["Idle"] * self.num_workers
        self.completed = 0
        self.failed = 0
        self.start_time = time.perf_counter()
        self.last_render_time = 0.0
        self._rendered_once = False
        self._last_headless_log = 0.0
        self._extra_info = ""

    def set_extra_info(self, text: str):
        self._extra_info = text

    def update_worker(self, worker_id: int, status_text: str):
        if 1 <= worker_id <= self.num_workers:
            self.worker_lines[worker_id - 1] = status_text

    def increment_done(self, count: int = 1):
        self.completed += count

    def increment_failed(self, count: int = 1):
        self.failed += count

    def render(self, force: bool = False):
        now = time.perf_counter()
        if not force and self.is_tty and (now - self.last_render_time < 0.08):
            return
        if not force and not self.is_tty and (now - self._last_headless_log < 2.5):
            return

        self.last_render_time = now
        elapsed = max(0.001, now - self.start_time)
        total_processed = self.completed + self.failed
        rate = total_processed / elapsed
        pct = (total_processed / self.total_items * 100) if self.total_items > 0 else 0.0
        rem_sec = ((self.total_items - total_processed) / rate) if rate > 0 and self.total_items > 0 else 0.0
        rem_str = f"{int(rem_sec // 60)}m {int(rem_sec % 60):02d}s" if rem_sec < 3600 else f"{rem_sec/3600:.1f}h"

        header = (
            f"🚀 [{self.title}] {total_processed:,}/{self.total_items:,} ({pct:.1f}%) "
            f"| ✅ {self.completed:,} | ❌ {self.failed:,} | Rate: {rate:.1f} items/s | ETA: {rem_str}"
        )
        if self._extra_info:
            header += f" | {self._extra_info}"

        sep = "=" * 74

        if self.is_tty:
            # Keep all lines strictly <= 74 chars to guarantee zero terminal wrapping on 80-col windows
            lines = [sep, header[:74], sep]
            for idx, w_text in enumerate(self.worker_lines, 1):
                clean_w = w_text.replace("\n", " ").strip()
                tag = f"[W{idx:<2}] "
                avail = max(10, 74 - len(tag))
                lines.append(f"{tag}{clean_w[:avail]}")
            lines.append(sep)

            buf = []
            if self._rendered_once:
                buf.append(f"\033[{len(lines)}A")
            for l in lines:
                buf.append(f"\r\033[K{l}\n")
            sys.stdout.write("".join(buf))
            sys.stdout.flush()
            self._rendered_once = True
        else:
            self._last_headless_log = now
            sys.stdout.write(f"{header} | Active Workers: {self.num_workers}\n")
            sys.stdout.flush()

    def finish(self):
        self.render(force=True)
        if self.is_tty:
            sys.stdout.write("\n")
            sys.stdout.flush()


def render_ai_metrics_report(
    metrics: MetricsCollector,
    slot_pool: Optional[SlotPool] = None,
    total_elapsed: float = 0.0,
):
    print("\n" + "=" * 96)
    print("📊 AI ENRICHMENT TELEMETRY & PER-COMPANY TOKEN CONSUMPTION REPORT")
    print("=" * 96)
    
    header = f"{'Company':<24} | {'Jobs':>6} | {'Prompt Tok':>12} | {'Output Tok':>12} | {'Total Tok':>12} | {'Avg Latency':>11} | {'Tok/Job':>9}"
    print(header)
    print("-" * 96)

    total_jobs = 0
    total_in = 0
    total_out = 0
    total_all = 0
    all_durations = []

    sorted_companies = sorted(metrics.companies.values(), key=lambda m: m.total_tokens, reverse=True)
    
    for c in sorted_companies:
        if c.jobs_enriched == 0:
            continue
        total_jobs += c.jobs_enriched
        total_in += c.tokens_in
        total_out += c.tokens_out
        total_all += c.total_tokens
        all_durations.extend(c.durations)
        tok_per_job = int(c.total_tokens / c.jobs_enriched) if c.jobs_enriched > 0 else 0
        avg_lat = f"{c.avg_duration:.2f}s"
        row = (
            f"{c.company[:24]:<24} | {c.jobs_enriched:>6} | {c.tokens_in:>12,} | {c.tokens_out:>12,} | "
            f"{c.total_tokens:>12,} | {avg_lat:>11} | {tok_per_job:>9,}"
        )
        print(row)

    print("=" * 96)
    overall_avg_lat = (sum(all_durations) / len(all_durations)) if all_durations else 0.0
    tok_per_sec = (total_all / total_elapsed) if total_elapsed > 0 else 0.0
    jobs_per_min = (total_jobs / (total_elapsed / 60.0)) if total_elapsed > 0 else 0.0

    print("📈 AGGREGATE SUMMARY:")
    print(f"   • Total Jobs Enriched     : {total_jobs:,}")
    print(f"   • Prompt Tokens (In)      : {total_in:,}")
    print(f"   • Completion Tokens (Out) : {total_out:,}")
    print(f"   • Grand Total Tokens      : {total_all:,}")
    print(f"   • Overall Avg Job Latency : {overall_avg_lat:.2f}s")
    print(f"   • Total Pipeline Duration : {total_elapsed:.2f}s")
    print(f"   • Throughput Rate         : {jobs_per_min:.1f} jobs/min ({tok_per_sec:,.0f} tokens/sec)")

    if slot_pool and slot_pool.slots:
        print("\n" + "-" * 96)
        print("⚡ GEMMA SLOTPOOL CHANNEL BREAKDOWN:")
        for s in slot_pool.slots:
            tot_slot_tok = s.total_in_tokens + s.total_out_tokens
            print(
                f"   • {s.name:<26} : {s.total_requests:>5} reqs | {s.total_errors:>2} errs | "
                f"in={s.total_in_tokens:,} | out={s.total_out_tokens:,} | total={tot_slot_tok:,} tokens"
            )
    print("=" * 96 + "\n")


def render_fetch_failure_table(metrics: MetricsCollector, max_rows: int = 30):
    """Per-company fetch outcomes, worst `max_rows` companies by failed fetches."""
    rows = [m for m in metrics.companies.values() if m.fetch_reasons]
    if not rows:
        return
    rows.sort(key=lambda m: sum(m.fetch_reasons.values()), reverse=True)
    skipped = len(rows) - max_rows
    rows = rows[:max_rows]
    print("\n" + "=" * 96)
    print("FETCH FAILURES BY COMPANY")
    print(f"{'Company':<28} | {'Tried':>6} | {'OK':>6} | Failed by reason")
    print("-" * 96)
    for m in rows:
        failed = sum(m.fetch_reasons.values())
        reasons = ", ".join(f"{r}={n}" for r, n in sorted(m.fetch_reasons.items(), key=lambda x: -x[1]))
        print(f"{m.company[:28]:<28} | {m.jobs_fetched + failed:>6} | {m.jobs_fetched:>6} | {reasons}")
    if skipped > 0:
        print(f"... and {skipped} more companies with failures (full detail in {_log_file}).")
    print("=" * 96 + "\n")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


# One browser render = a navigation plus its surviving same-host subresources.
# Charged as this many paced slots so the domain limiter prices it honestly.
BROWSER_FETCH_SLOTS = _env_int("SEEDER_BROWSER_FETCH_SLOTS", int(FETCH_CONFIG.get("browser_fetch_slots", 5)))
# Ceiling for the escalating per-domain 429 back-off (seconds).
MAX_THROTTLE_BACKOFF = _env_int("SEEDER_MAX_THROTTLE_BACKOFF", int(FETCH_CONFIG.get("max_throttle_backoff_s", 300)))


class DomainRateLimiter:
    """
    Ensures polite pacing across concurrent workers.
    Enforces a light cooldown interval (default: 1.0s) per domain, and bounds
    per-domain concurrency (SEEDER_DOMAIN_CONCURRENCY, default 2).

    Two, not five: one fetch_jd_two_tier() call is not one request. It can emit
    a detail API call, a page GET and a full Playwright navigation whose
    surviving same-host subresources add several more, so five concurrent
    workers on one host meant tens of in-flight requests against it.
    """
    def __init__(self, min_delay_seconds: float = 1.0, jitter_ratio: float = 0.2,
                 max_domain_concurrency: Optional[int] = None):
        self.default_delay = min_delay_seconds
        self.jitter_ratio = jitter_ratio
        self.max_domain_concurrency = max(1, max_domain_concurrency
                                          if max_domain_concurrency is not None
                                          else _env_int("SEEDER_DOMAIN_CONCURRENCY", int(FETCH_CONFIG.get("domain_concurrency", 2))))
        self.scheduled_times: Dict[str, float] = {}
        self.domain_semaphores: Dict[str, asyncio.Semaphore] = {}
        self._lock = asyncio.Lock()
        # Consecutive 429/503s and consecutive hard failures (blocked / timeout)
        # per domain; both reset on the domain's next good fetch (record_success).
        self.throttle_hits: Dict[str, int] = {}
        self.hard_fails: Dict[str, int] = {}
        self.trip_after = _env_int("SEEDER_DOMAIN_TRIP", int(FETCH_CONFIG.get("domain_trip", 8)))

    def get_domain(self, url: str) -> str:
        if not url:
            return "default"
        try:
            return urlparse(url).netloc.lower() or "default"
        except Exception:
            return "default"

    def get_domain_semaphore(self, domain: str) -> asyncio.Semaphore:
        if domain not in self.domain_semaphores:
            # config/host_limits.json (learned from real pulls) can only lower a host's concurrency.
            limit = limits_for(domain).get("concurrency") or self.max_domain_concurrency
            self.domain_semaphores[domain] = asyncio.Semaphore(max(1, min(limit, self.max_domain_concurrency)))
        return self.domain_semaphores[domain]

    def penalize(self, url: str, seconds: float):
        """
        A host answered 429/503: push its next allowed request out by `seconds`
        (already clamped by jd_fetcher.parse_retry_after). Sync on purpose -
        there is no await between the read and the write, so the event loop
        cannot interleave another worker and no lock is needed.
        """
        if not url or seconds <= 0:
            return
        domain = self.get_domain(url)
        # Exponential on repeats: a host that keeps answering 429 after its own
        # Retry-After is told to wait 2x, 4x, ... longer (capped), not the same again.
        hits = self.throttle_hits[domain] = self.throttle_hits.get(domain, 0) + 1
        seconds = min(seconds * 2 ** (hits - 1), MAX_THROTTLE_BACKOFF)
        target = time.monotonic() + seconds
        if target > self.scheduled_times.get(domain, 0.0):
            self.scheduled_times[domain] = target

    def record_result(self, url: str, liveness: str):
        """Feeds the breaker: blocked / timeout count up, any real answer resets."""
        domain = self.get_domain(url)
        kind = failure_kind(liveness)
        if kind == "blocked" or liveness == "uncertain:timeout":
            self.hard_fails[domain] = self.hard_fails.get(domain, 0) + 1
        elif kind in ("active", "expired", "bad"):
            self.hard_fails.pop(domain, None)
            if kind == "active":
                self.throttle_hits.pop(domain, None)

    def tripped(self, url: str) -> bool:
        """True once a domain has failed hard trip_after times in a row this run."""
        return self.trip_after > 0 and self.hard_fails.get(self.get_domain(url), 0) >= self.trip_after

    async def wait(self, url: str, slots: int = 1):
        """
        Paces one request against `url`'s domain. `slots` > 1 charges the domain
        for several: a browser render is a navigation plus every surviving
        same-host subresource, which must not be billed as a single GET.
        """
        if not url:
            return
        domain = self.get_domain(url)
        # A host's learned delay (config/host_limits.json) can only slow it down, never speed it up.
        delay = max(self.default_delay, float(limits_for(domain).get("delay_s") or 0))
        jitter = random.uniform(0.0, delay * self.jitter_ratio) if self.jitter_ratio > 0 else 0.0
        now = time.monotonic()

        async with self._lock:
            scheduled = self.scheduled_times.get(domain, 0.0)
            target_time = max(now, scheduled + delay) + jitter
            # This request goes at the normal pace; the extra slots push the
            # domain's *next* allowed request out instead of delaying this one.
            self.scheduled_times[domain] = target_time + max(0, int(slots) - 1) * delay
            sleep_duration = max(0.0, target_time - now)

        if sleep_duration > 0:
            await asyncio.sleep(sleep_duration)


def _read_providers_file(p: Path) -> List[Dict]:
    if not p.exists():
        return []
    with open(p, "r", encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, list):
        return data
    elif isinstance(data, dict):
        return data.get("companies", [])
    return []


def load_all_providers(providers_path: str = "providers.json", tier: str = "all") -> List[Dict]:
    """
    Curated boards from providers.json plus, when present, enumerated boards
    from providers-enumerated.json next to it (entries carry tier="enumerated"
    and jobs_found, and may name the company "name" instead of "company").
    A curated entry wins any name collision. `tier` filters the result:
    "curated", "enumerated", "seeded" (providers-seeded.json only) or "all".
    """
    p = Path(providers_path)
    curated = _read_providers_file(p)
    if not curated and not p.exists():
        logger.error(f"Providers file not found: {providers_path}")

    # Two curated entries for one company would corrupt closure: sightings are
    # recorded per company name, so each board would mark the other's jobs missing
    # and close them. Warn loudly rather than silently expiring live jobs.
    seen_curated = {}
    for t in curated:
        key = t.get("company", "").strip().lower()
        if key and key in seen_curated:
            logger.warning(
                f"providers.json lists '{t.get('company')}' twice "
                f"({seen_curated[key]} and {t.get('provider', '?')}); the second board's jobs "
                f"will be closed as missing every run. Keep one entry per company."
            )
        elif key:
            seen_curated[key] = t.get("provider", "?")

    curated_names = {t.get("company", "").lower() for t in curated}

    def _enumerated_like(filename: str, taken: set) -> List[Dict]:
        out: List[Dict] = []
        for e in _read_providers_file(p.with_name(filename)):
            e = dict(e)
            e["company"] = e.get("company") or e.get("name") or ""
            e["tier"] = "enumerated"
            # Enumerated board JSON ships inline descriptions; the per-job quality
            # gate in job_worker decides whether a remote fetch is still needed.
            e.setdefault("skip_jd_fetch", True)
            if e["company"] and e["company"].lower() not in taken:
                out.append(e)
        return out

    enumerated = _enumerated_like("providers-enumerated.json", curated_names)
    if tier == "seeded":
        # providers-seeded.json (scripts/emit_seeded.py): opt-in only, never part of
        # "all". Entries run through the enumerated batch pipeline; a name already
        # used by a curated/enumerated board is skipped (names key job closure).
        return _enumerated_like("providers-seeded.json", curated_names | {e["company"].lower() for e in enumerated})
    if tier == "curated":
        return curated
    if tier == "enumerated":
        return enumerated
    return curated + enumerated


def _enum_bucket(name: str, slots: int = 24) -> int:
    """Deterministic scheduling bucket for an enumerated board."""
    return int(hashlib.sha256((name or "").encode("utf-8")).hexdigest(), 16) % slots


def select_scheduled_targets(targets: List[Dict], runs: Dict[str, Dict], now: Optional[datetime] = None) -> List[Dict]:
    """
    Hourly runs cover the light and medium boards; heavy boards join every
    SEEDER_HEAVY_EVERY_HOURS hours (local time). A board is heavy when its last
    successful run returned more than SEEDER_HEAVY_JOBS jobs or its last run
    took longer than SEEDER_HEAVY_SECONDS. A board with no history runs now.
    """
    heavy_jobs = int(os.environ.get("SEEDER_HEAVY_JOBS", "2000"))
    heavy_seconds = int(os.environ.get("SEEDER_HEAVY_SECONDS", "60"))
    every = max(1, int(os.environ.get("SEEDER_HEAVY_EVERY_HOURS", "4")))
    hour = (now or datetime.now()).hour
    heavy = {c for c, r in runs.items() if r["jobs_found"] > heavy_jobs or r["seconds"] > heavy_seconds}
    include_heavy = hour % every == 0
    heavy_slots = max(1, 24 // every)
    chosen = []
    for t in targets:
        company = t.get("company")
        if t.get("tier") == "enumerated":
            # Enumerated boards run once a DAY, spread deterministically across
            # the 24 hourly runs by hash bucket.
            if company in heavy:
                # A heavy enumerated board keeps the heavy cadence by bucketing
                # into the heavy-slot hours only (a bucket off the every-N grid
                # would otherwise never run).
                if not include_heavy or _enum_bucket(company, heavy_slots) != hour // every:
                    continue
            elif _enum_bucket(company) != hour:
                continue
        elif company in heavy and not include_heavy:
            continue
        chosen.append(t)
    n_enum = sum(1 for t in chosen if t.get("tier") == "enumerated")
    logger.info(
        f"Scheduled run (hour {hour}): {len(chosen)} of {len(targets)} companies "
        f"({n_enum} enumerated in this hour's bucket); "
        f"{len(heavy)} heavy boards {'included' if include_heavy else 'skipped until the next ' + str(every) + '-hour slot'}."
    )
    return chosen


class BoardJobs(list):
    """A board's listings plus what the source said it holds (bridge.mjs completeness)."""
    fetched: int = 0
    total_reported: Optional[int] = None
    truncated: bool = False
    slices: Optional[int] = None


def scrape_provider_unfiltered(provider_target: Dict) -> List[Dict]:
    """Calls bridge.mjs to perform raw unfiltered job discovery for a provider."""
    import subprocess
    cmd = ["node", "sources/bridge.mjs", json.dumps(provider_target)]
    result = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        # 15 min default: headroom over the 240 s time budgets inside the large
        # providers; raise with SEEDER_LISTING_BUDGET_MS for sliced giants.
        timeout=_env_int("SEEDER_BRIDGE_TIMEOUT", 900),
    )
    if result.returncode != 0:
        logger.warning(f"Discovery script error for {provider_target.get('company')}: {result.stderr.strip()}")
        return BoardJobs()

    stdout = result.stdout.strip()
    if not stdout:
        return BoardJobs()

    try:
        data = json.loads(stdout)
        if isinstance(data, list):
            return BoardJobs(data)
        elif isinstance(data, dict):
            out = BoardJobs(data.get("jobs", []))
            out.fetched = data.get("raw_network_count", len(out))
            out.total_reported = data.get("total_reported")
            out.truncated = bool(data.get("truncated"))
            out.slices = data.get("slices")
            return out
    except Exception as e:
        logger.warning(f"Failed to parse bridge output for {provider_target.get('company')}: {e}")
    return BoardJobs()


COVERAGE_ALERT = 0.95


def account_crawl(session_factory, target: Dict, raw_jobs, seconds: float, ok: bool) -> Optional[str]:
    """
    Stores one company's crawl in crawl_runs and returns a WARN line when the board
    came back incomplete (fetched < 95% of the source's own total, or the provider
    said it stopped short), else None.
    """
    company = target.get("company", "Unknown")
    fetched = getattr(raw_jobs, "fetched", 0) or len(raw_jobs or [])
    reported = getattr(raw_jobs, "total_reported", None)
    truncated = bool(getattr(raw_jobs, "truncated", False)) or (
        reported is not None and fetched < COVERAGE_ALERT * reported)
    slices = getattr(raw_jobs, "slices", None)
    try:
        record_crawl_run(session_factory, company, target.get("provider"), fetched, reported, truncated, slices, seconds, ok)
    except Exception as e:
        logger.debug(f"crawl_runs write failed for {company}: {e}")
    if not truncated:
        return None
    pct = f" ({fetched / reported:.0%})" if reported else ""
    line = f"{company}: fetched {fetched} of {reported if reported is not None else '?'} reported{pct}"
    logger.warning(f"Incomplete board: {line}")
    return line


def log_coverage_summary(lines: List[str]) -> None:
    if lines:
        _report(f"Coverage: {len(lines)} boards incomplete (python -m scripts.coverage_report): " + "; ".join(lines[:10])
                + (" ..." if len(lines) > 10 else ""))


def _api_headers() -> Dict[str, str]:
    """The central API guards /v1/jobs* with a shared node key; without it every push 401s."""
    key = os.environ.get("CAREERAGENT_API_KEY", "").strip()
    return {"x-api-key": key} if key else {}


def check_remote_fingerprints(fingerprints: List[str], api_url: str = "https://api.careeragent.fyi") -> Dict:
    """Checks central API /v1/jobs/check for already ingested fingerprints."""
    if not fingerprints:
        return {}
    url = f"{api_url.rstrip('/')}/v1/jobs/check"
    try:
        with httpx.Client(timeout=30.0) as client:
            resp = client.post(url, json={"job_fingerprints": fingerprints}, headers=_api_headers())
            if resp.status_code == 200:
                return resp.json()
            else:
                hint = " (set CAREERAGENT_API_KEY to the API's NODE_API_KEY)" if resp.status_code == 401 else ""
                logger.warning(f"Remote fingerprint check failed with code {resp.status_code}{hint}")
    except Exception as e:
        logger.warning(f"Remote fingerprint check connection error: {e}")
    return {}


def push_jobs_to_central_api(jobs: List[Dict], api_url: str = "https://api.careeragent.fyi") -> bool:
    """Pushes a batch of discovered/enriched jobs to POST /v1/jobs staging queue."""
    if not jobs:
        return True
    url = f"{api_url.rstrip('/')}/v1/jobs"
    try:
        with httpx.Client(timeout=45.0) as client:
            resp = client.post(url, json={"jobs": jobs}, headers=_api_headers())
            if resp.status_code in (200, 201, 202):
                logger.info(f"Successfully pushed batch of {len(jobs)} jobs to {url} (status: {resp.status_code})")
                return True
            else:
                hint = " (set CAREERAGENT_API_KEY to the API's NODE_API_KEY)" if resp.status_code == 401 else ""
                logger.error(f"Pushing jobs failed with code {resp.status_code}{hint}: {resp.text[:200]}")
    except Exception as e:
        logger.error(f"Pushing jobs connection error: {e}")
    return False


def _cap_utf8(text: str, limit: int = 63000) -> str:
    """Bounds a description to the API's 64 KB field without splitting a character."""
    return (text or "").encode("utf-8")[:limit].decode("utf-8", errors="ignore")



def posted_at_or_now(date_posted, now_iso):
    """The posting's own datePosted when plausible (see plausible_posted_at), else now."""
    from database.db import plausible_posted_at
    return plausible_posted_at(date_posted, datetime.fromisoformat(now_iso)) or now_iso

def _push_via_api(rows: List[Dict], api_url: str) -> bool:
    records = []
    for row in rows:
        # location / country_code / workplace arrive normalised (database.db._row_for_sync).
        location = row.get("location")
        metadata = row.get("structured_metadata") or {}
        cleaned = row.get("cleaned_description") or ""
        # raw_description stays the scraped JD: cleaned_description is the AI's own
        # (shorter, reformatted) field and must never stand in for it. Only a row
        # with no raw text at all falls back to cleaned, so the staging row still
        # lands with a description.
        safe_jd = _cap_utf8(row.get("raw_description") or cleaned)
        safe_cleaned = _cap_utf8(cleaned)
        now_iso = datetime.now(timezone.utc).isoformat()
        records.append({
            "job_fingerprint": row["fingerprint"],
            "company": row["company"],
            "title": row["title"],
            "url": row["url"],
            "location": location,
            "country_code": row.get("country_code"),
            "country": infer_country(location)[1] if row.get("country_code") else None,
            "ats_provider": row.get("ats_provider"),
            "workplace_type": row.get("workplace") or "onsite",
            "raw_description": safe_jd,
            "cleaned_description": safe_cleaned or None,
            "structured_metadata": metadata,
            "posted_at": posted_at_or_now(row.get("date_posted"), now_iso),
            "canonical_url": row["url"],
            "company_name": row["company"],
            "job_title": row["title"],
            "location_raw": row.get("location_raw") or location,
            "description_raw": safe_jd,
            "discovered_at": now_iso,
        })
    return push_jobs_to_central_api(records, api_url)


def push_pending_jobs(session_factory, api_url: str, batch_size: int = 50) -> Dict[str, int]:
    """
    Writes everything the central store has not received yet, and stamps each
    batch that succeeds; a failed or interrupted batch stays queued and is
    retried on the next run.

    With DATABASE_URL set (the enricher container) it writes straight to the
    production Postgres `jobs` table: upserts enriched open jobs, expires jobs
    that closed, and refreshes last_verified_at for jobs seen again. Without it
    (the seeder container, behind the VPN) it falls back to POST /v1/jobs, which
    only covers new jobs.
    """
    result = {"pushed": 0, "failed": 0, "expired": 0, "verified": 0}
    flagged = flag_not_a_job(session_factory)  # closes them; the Postgres path below expires any pushed copy
    if flagged:
        logger.info(f"{flagged} talent-community / open-application postings marked not_a_job.")

    def pending_batches():
        """One batch of unpushed rows at a time, keyed on id: the queue grows every
        run while the central store is unreachable and must not be held in RSS."""
        after_id = 0
        while True:
            batch = get_unpushed_jobs(session_factory, limit=batch_size, after_id=after_id)
            if not batch:
                return
            after_id = batch[-1]["id"]  # a failed batch stays queued; paging still advances
            yield batch

    if not pg.is_configured():
        for batch in pending_batches():
            if _push_via_api(batch, api_url):
                mark_pushed(session_factory, [r["fingerprint"] for r in batch])
                result["pushed"] += len(batch)
            else:
                result["failed"] += len(batch)
    else:
        try:
            conn = pg.connect()  # before any row is read: a dead Postgres must fail cheaply
        except Exception as e:
            logger.error(f"Postgres connection failed: {e}. Everything stays queued for the next run.")
            return result
        with conn:
            for batch in pending_batches():
                try:
                    pg.upsert_jobs(conn, batch)
                    mark_pushed(session_factory, [r["fingerprint"] for r in batch])
                    result["pushed"] += len(batch)
                except Exception as e:
                    logger.error(f"Postgres upsert of {len(batch)} jobs failed: {e}")
                    result["failed"] += len(batch)
            closures = get_unsynced_closures(session_factory)
            for i in range(0, len(closures), 1000):
                chunk = closures[i:i + 1000]
                try:
                    result["expired"] += pg.expire_jobs(conn, chunk)
                    mark_pushed(session_factory, chunk)
                except Exception as e:
                    logger.error(f"Postgres expire of {len(chunk)} jobs failed: {e}")
            seen = get_unsynced_sightings(session_factory)
            for i in range(0, len(seen), 1000):
                chunk = seen[i:i + 1000]
                try:
                    result["verified"] += pg.mark_verified(conn, chunk)
                    mark_verified_synced(session_factory, chunk)
                except Exception as e:
                    logger.error(f"Postgres last_verified_at refresh failed: {e}")

    if result["failed"]:
        logger.warning(f"{result['failed']} jobs could not be written; they stay queued and will be retried on the next run.")
    return result


async def job_worker(
    worker_id: int,
    queue: asyncio.Queue,
    rate_limiter: DomainRateLimiter,
    session_factory,
    slot_pool: Optional[SlotPool],
    http_client: httpx.AsyncClient,
    enriched_sink: List[Dict],
    total_count: int,
    progress_counter: Dict[str, int],
    counter_lock: asyncio.Lock,
    mode: str = "all",  # "fetch_only", "enrich_only", "all"
    live_dashboard: Optional[LiveDashboard] = None,
    metrics: Optional[MetricsCollector] = None,
    verbose: bool = False,
    slot_sampler: Optional["SlotSampler"] = None,
):
    """
    Concurrent worker processing jobs from the queue with rate-limited fetch
    and parallel Gemma slot-pool AI extraction.
    Concurrent worker processing jobs from the queue with rate-limited fetch,
    parallel Gemma slot-pool AI extraction, and live dashboard integration.
    """
    if worker_id > 1:
        stagger_sec = min((worker_id - 1) * 0.75, 6.0)
        await asyncio.sleep(stagger_sec)

    while True:
        job = await queue.get()
        # Bound before the try so the handler below can always log and record.
        company, title, fetch_duration = "Unknown", "Unknown", 0.0
        try:
            if job is None:
                if live_dashboard:
                    live_dashboard.update_worker(worker_id, "Idle")
                break

            async with counter_lock:
                progress_counter["done"] += 1
                current_num = progress_counter["done"]

            title = job.get("title", "Unknown")
            company = job.get("company", "Unknown")
            url = job.get("url", "")
            location = job.get("location", "Unknown")
            ats_provider = job.get("provider", "generic")

            if verbose or not live_dashboard:
                pct = round((current_num / total_count) * 100, 1)
                logger.info(f"[W{worker_id}] [{current_num}/{total_count} ({pct}%)] Processing: {company} - {title}")
            t_job_start = time.perf_counter()
            start_clock = datetime.now().strftime("%H:%M:%S")

            card_text = job.get("raw_description") or job.get("description") or ""
            # Providers cap a free list-payload description at DESCRIPTION_CAP
            # chars (sources/providers/_html-to-text.mjs); one that long was cut,
            # so fetch the full posting instead. Judged on the text as received
            # (whitespace collapsing can shave a few chars off a capped one), and
            # only near the cap: Greenhouse/Ashby ship the whole JD inline, and
            # the old ">= 4000" sent every long one to a needless refetch.
            jd_truncated = DESCRIPTION_CAP - 10 <= len(card_text) <= DESCRIPTION_CAP
            # Escaped markup (Greenhouse `content`) is decoded here instead of
            # failing as escaped_html and costing a remote fetch.
            jd_text = clean_jd_text(card_text, title, company) or ""
            fetch_duration = 0.0
            skip_jd_fetch = job.get("skip_jd_fetch", False)
            # Stored with the row: raw payload for job_raw, JSON-LD dates, inferred_from.
            extra: Dict[str, Any] = {}
            detail_locations: List[str] = []  # the detail module's `locations` (Workday), for the India gate
            card_raw = {"tier": "inline", "content_type": "text/plain", "payload": card_text}

            if live_dashboard:
                status_verb = "Enriching" if mode == "enrich_only" else "Fetching"
                live_dashboard.update_worker(worker_id, f"🟡 [{status_verb}] {company} - {title[:32]}")
                live_dashboard.render()

            force_pw = job.get("force_playwright", False)
            # -------------------------------------------------------------
            # STAGE 1: Fetch Full JD Text (Skipped in enrich_only mode or if skip_jd_fetch is set)
            # -------------------------------------------------------------
            # A card that fails the quality check (empty, nav menu, loading shell, ...)
            # is fetched too.
            provider_q = assess(jd_text, title, company)
            provider_ok = provider_q["ok"]
            outcome = "ok"
            # A card description only skips the fetch when it is actually usable;
            # platforms whose list API ships no body (e.g. SmartRecruiters) fall
            # through to the normal fetch path instead of being recorded as bad.
            if skip_jd_fetch and mode != "enrich_only" and provider_ok and not jd_truncated:
                logger.debug(f"[W{worker_id}] [Fetch] Skipped remote fetch for {company} (using card description: {len(jd_text)} chars): {title}")
                extra["raw"] = card_raw
                if live_dashboard and mode == "fetch_only":
                    live_dashboard.update_worker(worker_id, f"🟢 {company} - {title[:32]} (card desc)")
                if metrics:
                    await metrics.record_fetch(company, success=True, duration=0.0)
            elif mode != "enrich_only" and (force_pw or jd_truncated or not provider_ok):
                domain = rate_limiter.get_domain(url)
                sem = rate_limiter.get_domain_semaphore(domain)
                # Playwright is certain here (forced, or HTTP is known useless for
                # this company/domain), so pace the host for a whole render.
                slots = BROWSER_FETCH_SLOTS if (force_pw or is_http_failed(company, domain)) else 1
                liveness = "uncertain"
                text = None
                info: Dict[str, Any] = {}
                inferred = await slot_sampler.infer(job) if slot_sampler else None
                if inferred:
                    # Evergreen slot: copy the JD the slot's first fetches all agreed on.
                    extra["inferred_from"], text = inferred
                    liveness = "active"
                    logger.info(f"[W{worker_id}] Inferred JD from row {inferred[0]} (evergreen slot): {company} - {title}")
                elif rate_limiter.tripped(url):
                    # The domain blocked or timed out trip_after times in a row
                    # this run: leave its rows for the next run instead of feeding
                    # it more requests (the row is not touched, see below).
                    liveness = "skipped:domain_tripped"

                # Only a quick network failure or a throttle is worth a second
                # try; blocked / bad:<reason> / expired would just repeat, and a
                # timeout (up to ~80 s of detail + HTTP + render) retried at once
                # only loads a host that is already struggling.
                for attempt in (1, 2) if liveness == "uncertain" else ():
                    async with sem:
                        await rate_limiter.wait(url, slots=slots)
                        t_fetch_start = time.perf_counter()
                        info = {}
                        text, liveness = await fetch_jd_two_tier(
                            url,
                            allow_playwright=True,
                            force_playwright=force_pw,
                            company=company,
                            title=title,
                            ats_provider=ats_provider,
                            info=info,
                        )
                        fetch_duration = time.perf_counter() - t_fetch_start
                    # 429/503: back the whole domain off by Retry-After, then let
                    # rate_limiter.wait() above serve the delay on the retry. The old
                    # flat 1.0s re-ran the full two-tier (Playwright included) into a
                    # host that had just asked for quiet.
                    rate_limiter.record_result(url, liveness)
                    retry_after = throttled_seconds(liveness)
                    if retry_after is not None:
                        rate_limiter.penalize(url, retry_after)
                        liveness = "throttled"
                    retryable = liveness == "throttled" or (
                        failure_kind(liveness) == "uncertain"
                        and liveness not in ("uncertain:timeout", "uncertain:pw_given_up"))
                    if not retryable or attempt == 2:
                        break
                    if live_dashboard:
                        live_dashboard.update_worker(worker_id, f"🟠 [{company}] Quick retry...")
                        live_dashboard.render()
                    if retry_after is None:
                        await asyncio.sleep(1.0)

                extra.update({k: info[k] for k in ("date_posted", "valid_through") if info.get(k)})
                if info.get("payload"):
                    extra["raw"] = {**info, "latency_ms": int(fetch_duration * 1000)}
                # A failed fetch is not proof the posting is gone: otherwise keep the
                # provider's own (possibly truncated) description if it passes the quality check.
                detail_locations = info.get("locations") or []
                if liveness == "active" and text:
                    jd_text = text
                    if slot_sampler and not inferred:
                        slot_sampler.record(job, text)
                elif liveness == "expired" or not provider_ok:
                    outcome = liveness
                else:
                    extra["raw"] = card_raw  # the stored text is the card's

            if outcome.startswith("skipped:"):
                logger.info(f"[W{worker_id}] Left for the next run ({outcome}): {company} - {title}")
                if metrics:
                    await metrics.record_fetch(company, success=False, duration=0.0, reason=outcome)
                continue
            if outcome != "ok":
                save_fetch_result(session_factory, job, None, outcome, extra)
                if verbose or not live_dashboard:
                    logger.warning(f"[W{worker_id}] Skipped ({outcome}) in {fetch_duration:.2f}s: {title}")
                if live_dashboard:
                    live_dashboard.update_worker(worker_id, f"⚪ {company} - {title[:32]} ({outcome})")
                    live_dashboard.increment_failed()
                    live_dashboard.render()
                if metrics:
                    await metrics.record_fetch(company, success=False, duration=fetch_duration, reason=outcome)
                continue
            if fetch_duration:
                logger.info(f"[W{worker_id}] [Fetch] Finished in {fetch_duration:.2f}s ({len(jd_text):,} chars) for: {company} - {title}")
                if live_dashboard and mode == "fetch_only":
                    live_dashboard.update_worker(worker_id, f"🟢 {company} - {title[:32]} ({fetch_duration:.2f}s)")
                if metrics:
                    await metrics.record_fetch(company, success=True, duration=fetch_duration)

            # India gate, second look (database.geo.india_gate): a listing queued with no
            # usable location, or kept for its remote label, is judged again on its JD and
            # the detail page's locations. Out of scope: stored 'listed', no AI, no push.
            if mode != "enrich_only" and job.get("jd_tier") != 3:
                job["jd_tier"] = jd_tier(location, target_countries(), jd_text, detail_locations,
                                         job.get("company_has_india", False), job.get("company_india_only", False))
                if job["jd_tier"] == 3:
                    upsert_job(session_factory, {
                        "fingerprint": job["fingerprint"], "company": company, "title": title, "url": url,
                        "location": location, "ats_provider": ats_provider, "status": "listed", "jd_tier": 3})
                    logger.info(f"[W{worker_id}] Outside India on its JD, stored as 'listed': {company} - {title}")
                    if live_dashboard:
                        live_dashboard.increment_done()
                        live_dashboard.render()
                    continue

            # If in fetch_only mode, save to SQLite with status='fetched' and stop
            if mode == "fetch_only":
                save_fetch_result(session_factory, job, jd_text, "active", extra)
                fetch_total_dur = time.perf_counter() - t_job_start
                end_clock = datetime.now().strftime("%H:%M:%S")
                logger.debug(
                    f"[W{worker_id}] [{current_num}/{total_count}] ✅ Saved raw JD to SQLite ({len(jd_text):,} chars) "
                    f"in {fetch_total_dur:.2f}s (Started: {start_clock} | Ended: {end_clock}): {company} - {title}"
                )
                if live_dashboard:
                    live_dashboard.increment_done()
                    live_dashboard.render()
                continue

            # -------------------------------------------------------------
            # STAGE 2: Parallel AI Extraction via Gemma SlotPool
            # -------------------------------------------------------------
            if not slot_pool:
                logger.error(f"[W{worker_id}] SlotPool is required for AI enrichment. Skipping.")
                continue

            if live_dashboard:
                live_dashboard.update_worker(worker_id, f"⏳ {company} - {title[:28]} (waiting for AI slot...)")
                live_dashboard.render()

            def _on_slot_leased(s):
                if live_dashboard:
                    slot_tag = s.name.split("[")[-1].replace("]", "") if "[" in s.name else s.name
                    live_dashboard.update_worker(worker_id, f"🤖 [{slot_tag}] {company} - {title[:26]} (extracting...)")
                    live_dashboard.render()

            t_ai_start = time.perf_counter()
            try:
                extraction = await extract_job_metadata_async(
                    raw_description=jd_text,
                    title=title,
                    company=company,
                    slot_pool=slot_pool,
                    http_client=http_client,
                    on_slot_acquired=_on_slot_leased,
                )
            except QuotaExhausted as e:
                logger.warning(f"[W{worker_id}] {e}; saving {company} - {title} as 'fetched' for the enricher.")
                extraction = {}
            ai_duration = time.perf_counter() - t_ai_start
            total_job_duration = time.perf_counter() - t_job_start
            end_clock = datetime.now().strftime("%H:%M:%S")

            slot_used = extraction.pop("_slot_used", "N/A")
            token_usage = extraction.pop("_tokens", {})
            ai_elapsed = extraction.pop("_elapsed_sec", ai_duration)
            tot_tok = token_usage.get("total", token_usage.get("in", 0) + token_usage.get("out", 0))

            if metrics:
                await metrics.record_enrichment(company, token_usage, ai_duration, success=has_metadata(extraction))

            if not has_metadata(extraction):
                # No usable AI answer: keep the fetched text as 'fetched' so the enricher retries it.
                save_fetch_result(session_factory, job, jd_text, "active", extra)
                if live_dashboard:
                    live_dashboard.increment_failed()
                    live_dashboard.render()
                continue

            if live_dashboard:
                slot_tag = slot_used.split("[")[-1].replace("]", "") if "[" in slot_used else slot_used
                live_dashboard.update_worker(worker_id, f"🟢 [{slot_tag}] {company} - {title[:28]} ({ai_duration:.1f}s, {tot_tok:,}t)")
                live_dashboard.increment_done()
                live_dashboard.render()

            metadata = extraction.get("structured_metadata") or {k: v for k, v in extraction.items() if not k.startswith("_")}
            cleaned_jd = None  # the description is never model-written; pg.to_params renders it with jd_markdown

            if verbose or not live_dashboard:
                pct = round((current_num / total_count) * 100, 1)
                preview = jd_text[:280].replace("\n", " ").strip()
                print("\n" + "=" * 80)
                print(f"📌 [W{worker_id}] [{current_num}/{total_count} ({pct}%)] {company} — {title}")
                print(f"🔗 URL: {url}")
                print(f"📍 Location: {location} | ATS: {ats_provider}")
                print(f"⏱️  Timings: Fetch: {fetch_duration:.2f}s | Gemma Extraction: {ai_duration:.2f}s")
                print(f"📄 Description: {len(jd_text)} chars")
                print(f"⏱️  Timeline:")
                print(f"   • Started at       : {start_clock}")
                print(f"   • Finished at      : {end_clock}")
                print(f"   • Fetch Duration   : {fetch_duration:.2f}s")
                print(f"   • AI Slot Duration : {ai_elapsed:.2f}s")
                print(f"   • Total Turnaround : {total_job_duration:.2f}s")
                print(f"📊 Metrics & Resources:")
                print(f"   • AI Slot Channel  : {slot_used}")
                print(f"   • Tokens (in/out)  : in={token_usage.get('in', 0):,} | out={token_usage.get('out', 0):,} | total={tot_tok:,}")
                print(f"📝 Cleaned Markdown Preview:\n{preview}...")
                print(f"\n🤖 Extracted Structured Metadata:\n{json.dumps(metadata, indent=2)}")
                print("=" * 80 + "\n")

            is_expired = bool(extraction.get("is_expired", False) or metadata.get("is_expired", False))
            status = "expired" if is_expired else "enriched"

            # Save locally in SQLite as 'enriched' or 'expired'
            db_record = {
                "fingerprint": job["fingerprint"],
                "ats_provider": ats_provider,
                "company": company,
                "title": title,
                "url": url,
                "location": location,
                "workplace": metadata.get("remote_policy", "onsite"),
                "raw_description": jd_text,
                "cleaned_description": cleaned_jd,
                "structured_metadata": metadata,
                "status": status,
                "jd_tier": job.get("jd_tier"),
                **extra,
            }
            upsert_job(session_factory, db_record)

            if not is_expired:  # counted only; push_pending_jobs reads SQLite
                enriched_sink.append(job["fingerprint"])
        except Exception as e:
            # One unhandled error used to kill this worker task silently and leak
            # an un-task_done item; losing every worker then hung queue.join()
            # forever. Record the job as a failed fetch and keep going.
            logger.error(f"[W{worker_id}] Unhandled error on {company} - {title}: {e}", exc_info=True)
            if job:
                try:
                    save_fetch_result(session_factory, job, None, "error")
                except Exception as save_err:
                    logger.error(f"[W{worker_id}] Could not record the failed fetch: {save_err}")
            if live_dashboard:
                live_dashboard.update_worker(worker_id, f"⚠️ Error: {str(e)[:30]}")
                live_dashboard.increment_failed()
                live_dashboard.render()
            if metrics:
                await metrics.record_fetch(company, success=False, duration=fetch_duration, reason="error")
        finally:
            queue.task_done()


async def batch_enrich_worker(
    worker_id: int,
    queue: asyncio.Queue,
    session_factory: Any,
    slot_pool: SlotPool,
    http_client: httpx.AsyncClient,
    enriched_sink: List[Dict],
    total_count: int,
    progress_counter: Dict[str, int],
    counter_lock: asyncio.Lock,
    live_dashboard: Optional[LiveDashboard] = None,
    metrics: Optional[MetricsCollector] = None,
    verbose: bool = False,
    stop: Optional[Dict[str, bool]] = None,
):
    """
    Dedicated worker for Stage 2 (--enrich-only). Sets stop["quota"] when the
    AI quota runs out; later batches are then skipped and stay 'fetched'.
    Processes multi-job batches in a single AI request per leased slot,
    massively improving throughput and staying well within Google AI Studio RPD limits.
    """
    if worker_id > 1:
        stagger_sec = (worker_id - 1) * 1.5
        if live_dashboard:
            live_dashboard.update_worker(worker_id, f"⏳ Staggering startup ({stagger_sec:.1f}s)...")
            live_dashboard.render()
        await asyncio.sleep(stagger_sec)

    while True:
        batch = await queue.get()
        if batch is None:
            if live_dashboard:
                live_dashboard.update_worker(worker_id, "Idle")
                live_dashboard.render()
            queue.task_done()
            break

        batch_len = len(batch)
        sample_company = batch[0].get("company", "Unknown")
        sample_title = batch[0].get("title", "Unknown")
        if stop is not None and stop.get("quota"):
            queue.task_done()
            continue

        try:
            if live_dashboard:
                live_dashboard.update_worker(
                    worker_id,
                    f"⏳ [{batch_len} jobs] {sample_company[:18]} (waiting for slot...)"
                )
                live_dashboard.render()

            def _on_slot_leased(s):
                if live_dashboard:
                    slot_tag = s.name.split("[")[-1].replace("]", "") if "[" in s.name else s.name
                    live_dashboard.update_worker(
                        worker_id,
                        f"🤖 [{slot_tag}] {batch_len} jobs ({sample_company[:14]}...) (extracting...)"
                    )
                    live_dashboard.render()

            t0 = time.perf_counter()
            start_clock = datetime.now().strftime("%H:%M:%S")

            results = await extract_batch_metadata_async(
                batch=batch,
                slot_pool=slot_pool,
                http_client=http_client,
                on_slot_acquired=_on_slot_leased,
            )
            duration = time.perf_counter() - t0
            end_clock = datetime.now().strftime("%H:%M:%S")

            slot_used = "N/A"
            token_usage = {}
            tot_tok = 0
            if results:
                slot_used = results[0].get("_slot_used", "N/A")
                token_usage = results[0].get("_tokens", {})
                tot_tok = token_usage.get("total", token_usage.get("in", 0) + token_usage.get("out", 0))

            # Save all results to SQLite and enriched_sink. A job without a real AI
            # answer keeps its text as 'fetched' so the next run retries it, but the
            # attempt is counted: after MAX_ENRICH_ATTEMPTS the row goes 'failed'
            # instead of heading the queue again on every run.
            ok = 0
            no_metadata: List[str] = []
            for job, extraction in zip(batch, results):
                if not has_metadata(extraction):
                    no_metadata.append(job["fingerprint"])
                    continue
                ok += 1
                company = job.get("company", "Unknown")
                title = job.get("title", "Unknown")
                url = job.get("url", "")
                location = job.get("location", "")
                jd_text = job.get("raw_description") or ""

                metadata = extraction.get("structured_metadata") or {k: v for k, v in extraction.items() if not k.startswith("_")}
                cleaned_jd = None  # never model-written; the push renders raw_description with jd_markdown

                is_expired = bool(extraction.get("is_expired", False) or metadata.get("is_expired", False))
                status = "expired" if is_expired else "enriched"

                db_record = {
                    "fingerprint": job["fingerprint"],
                    "company": company,
                    "title": title,
                    "url": url,
                    "location": location,
                    "workplace": metadata.get("remote_policy"),  # normalised by upsert_job
                    "raw_description": jd_text,
                    "cleaned_description": cleaned_jd,
                    "structured_metadata": metadata,
                    "status": status,
                }
                upsert_job(session_factory, db_record)
                logger.debug(f"[W{worker_id}] DB Updated [status={status}]: {job['fingerprint'][:12]} | {company} — {title[:40]}")

                if not is_expired:  # counted only; push_pending_jobs reads SQLite
                    enriched_sink.append(job["fingerprint"])

            gave_up = bump_enrich_attempts(session_factory, no_metadata)
            if gave_up:
                logger.warning(f"[W{worker_id}] {gave_up} rows hit MAX_ENRICH_ATTEMPTS and are now 'failed' "
                               f"(see scripts/export_bad_jds.py).")

            if metrics:
                if ok:
                    await metrics.record_enrichment(sample_company, token_usage, duration, success=True, count=ok)
                if batch_len - ok:
                    await metrics.record_enrichment(sample_company, {}, duration, success=False, count=batch_len - ok)

            async with counter_lock:
                progress_counter["done"] += batch_len
                done_so_far = progress_counter["done"]

            pct = round((done_so_far / total_count) * 100, 1)

            logger.info(
                f"[W{worker_id}] [{slot_used}] Batch of {batch_len}: {ok} enriched, {batch_len - ok} left 'fetched' "
                f"({duration:.2f}s, {tot_tok:,} tokens). Sample: {sample_company} - {sample_title} | Progress: {done_so_far}/{total_count} ({pct}%)"
            )

            if live_dashboard:
                slot_tag = slot_used.split("[")[-1].replace("]", "") if "[" in slot_used else slot_used
                live_dashboard.update_worker(
                    worker_id,
                    f"🟢 [{slot_tag}] {batch_len} jobs ({duration:.1f}s, {tot_tok:,}t)"
                )
                live_dashboard.increment_done(count=ok)
                live_dashboard.increment_failed(count=batch_len - ok)
                live_dashboard.render()

            if verbose or not live_dashboard:
                print(f"\n[{start_clock} ➔ {end_clock}] [W{worker_id}] ✅ Batch done: {batch_len} jobs ({done_so_far}/{total_count}, {pct}%) in {duration:.2f}s | {tot_tok:,} tokens via {slot_used}")
                for j, res in zip(batch[:2], results[:2]):
                    print(f"   • {j.get('company')} — {j.get('title')}: yoe={res.get('yoe_min')}-{res.get('yoe_max')}, tech={res.get('tech_stack', [])[:3]}")
                if batch_len > 2:
                    print(f"   ... and {batch_len - 2} more jobs in batch.")

        except QuotaExhausted as e:
            if stop is not None:
                stop["quota"] = True
            logger.warning(f"[W{worker_id}] {e}: stopping enrichment; this batch stays 'fetched'.")
            if live_dashboard:
                live_dashboard.update_worker(worker_id, "⛔ AI quota exhausted")
                live_dashboard.render()
        except Exception as e:
            logger.error(f"[W{worker_id}] Unhandled error processing batch from {sample_company}: {e}", exc_info=True)
            if live_dashboard:
                live_dashboard.update_worker(worker_id, f"⚠️ Error: {str(e)[:30]}")
                live_dashboard.increment_failed(batch_len)
                live_dashboard.render()
        finally:
            queue.task_done()


async def run_enumerated_batches(
    enum_targets: List[Dict],
    session_factory,
    metrics: MetricsCollector,
    concurrency: int,
    min_domain_delay: float = 1.0,
    fetch_only: bool = True,
    discovery_only: bool = False,
    max_jobs: Optional[int] = None,
    api_keys: Optional[List[str]] = None,
) -> Dict[str, int]:
    """
    Memory-bounded pipeline for the enumerated tier: discover -> dedupe ->
    fetch/save one batch of SEEDER_ENUM_BATCH companies at a time, releasing
    each batch's job dicts before the next, so a 25k-board sweep never holds
    the whole discovery (~900k jobs with inline descriptions) in RSS.
    No discovery cache file is written; logging is one aggregate line per batch.
    """
    batch_size = max(1, int(os.environ.get("SEEDER_ENUM_BATCH", "200")))  # companies per batch: ~5-10k jobs peak, sane for 4 GB
    close_after = int(os.environ.get("SEEDER_CLOSE_AFTER_MISSES", "2"))
    close_after_hours = float(os.environ.get("SEEDER_CLOSE_AFTER_HOURS", "24"))
    browser_sem = asyncio.Semaphore(int(os.environ.get("SEEDER_BROWSER_DISCOVERY_CONCURRENCY", "3")))
    disc_sem = asyncio.Semaphore(concurrency)
    rate_limiter = DomainRateLimiter(min_delay_seconds=min_domain_delay)
    slot_pool = None if fetch_only else build_slot_pool(api_keys)
    worker_mode = "fetch_only" if fetch_only else "all"
    slot_sampler = make_slot_sampler(session_factory)

    totals = {"companies": 0, "new": 0, "seen": 0, "discovery_failures": 0, "closed": 0, "reopened": 0}
    coverage_lines: List[str] = []
    num_batches = (len(enum_targets) + batch_size - 1) // batch_size
    logger.info(f"=== Enumerated tier: {len(enum_targets)} boards in {num_batches} batches of {batch_size} ===")

    async def discover_one(target: Dict) -> List[Dict]:
        company = target.get("company", "Unknown")
        t0 = time.perf_counter()
        try:
            async with disc_sem:
                if target.get("transport") == "browser":
                    async with browser_sem:
                        raw_jobs = await asyncio.to_thread(scrape_provider_unfiltered, target)
                else:
                    raw_jobs = await asyncio.to_thread(scrape_provider_unfiltered, target)
        except Exception as e:
            logger.debug(f"[enumerated] discovery failed for {company}: {e}")
            await asyncio.to_thread(record_company_run, session_factory, company, 0, time.perf_counter() - t0, False)
            totals["discovery_failures"] += 1
            return []
        out = []
        for j in raw_jobs:
            if j.get("url") and j.get("title"):
                j["fingerprint"] = compute_job_fingerprint(j["url"])
                j["company"] = company
                j["provider"] = target.get("provider", "generic")
                # Some providers (e.g. greenhouse) ship the inline description as
                # escaped HTML and rely on a page fetch; strip it to plain text
                # here so the no-fetch path can use it directly. Block structure
                # stays as lines (`- ` items, `### ` headings) for jd_markdown.
                if j.get("description"):
                    j["description"] = html_fragment_to_text(j["description"])
                if target.get("skip_jd_fetch") or j.get("skip_jd_fetch"):
                    j["skip_jd_fetch"] = True
                if target.get("retriever") == "playwright" or target.get("force_playwright"):
                    j["force_playwright"] = True
                out.append(j)
        if out:
            delta = await asyncio.to_thread(
                record_company_sightings, session_factory, company,
                {j["fingerprint"]: j.get("location") for j in out}, close_after, close_after_hours,
            )
            totals["closed"] += delta["closed"]
            totals["reopened"] += delta["reopened"]
        else:
            totals["discovery_failures"] += 1
        await metrics.record_discovery(company, len(out))
        await asyncio.to_thread(record_company_run, session_factory, company, len(out), time.perf_counter() - t0, bool(out))
        warn = await asyncio.to_thread(account_crawl, session_factory, target, raw_jobs, time.perf_counter() - t0, bool(out))
        if warn:
            coverage_lines.append(warn)
        return out

    processed = 0
    async with httpx.AsyncClient(timeout=150.0) as http_client:
        for bn in range(num_batches):
            batch_targets = enum_targets[bn * batch_size:(bn + 1) * batch_size]
            t_batch = time.perf_counter()
            results = await asyncio.gather(*(discover_one(t) for t in batch_targets))
            batch_jobs = [j for out in results for j in out]
            results = None
            existing = get_existing_fingerprints(session_factory, [j["fingerprint"] for j in batch_jobs])
            delta_jobs = [j for j in batch_jobs if j["fingerprint"] not in existing]
            seen_count = len(batch_jobs) - len(delta_jobs)
            batch_jobs = None  # release discovery payloads before fetching
            delta_jobs = split_by_tier(session_factory, delta_jobs)
            delta_jobs = order_fetch_queue(delta_jobs)
            if max_jobs:
                delta_jobs = delta_jobs[: max(0, max_jobs - processed)]

            if delta_jobs and not discovery_only:
                queue: asyncio.Queue = asyncio.Queue()
                for j in delta_jobs:
                    queue.put_nowait(j)
                dash = LiveDashboard(f"Enumerated batch {bn + 1}/{num_batches}", concurrency, len(delta_jobs))
                sink: List = []
                progress_counter = {"done": 0}
                counter_lock = asyncio.Lock()
                workers = [
                    asyncio.create_task(job_worker(
                        worker_id=w,
                        queue=queue,
                        rate_limiter=rate_limiter,
                        session_factory=session_factory,
                        slot_pool=slot_pool,
                        http_client=http_client,
                        enriched_sink=sink,
                        total_count=len(delta_jobs),
                        progress_counter=progress_counter,
                        counter_lock=counter_lock,
                        mode=worker_mode,
                        live_dashboard=dash,
                        metrics=metrics,
                        slot_sampler=slot_sampler,
                    ))
                    for w in range(1, concurrency + 1)
                ]
                await queue.join()
                for _ in workers:
                    await queue.put(None)
                await asyncio.gather(*workers)
                dash.finish()

            processed += len(delta_jobs or [])
            totals["companies"] += len(batch_targets)
            totals["new"] += len(delta_jobs or [])
            totals["seen"] += seen_count
            line = (
                f"[enumerated] batch {bn + 1}/{num_batches}: "
                f"companies {totals['companies']}/{len(enum_targets)} | "
                f"jobs new={totals['new']:,} seen={totals['seen']:,} | "
                f"discovery failures={totals['discovery_failures']} | "
                f"{time.perf_counter() - t_batch:.1f}s"
            )
            delta_jobs = None
            logger.info(line)
            print(line)
            if max_jobs and processed >= max_jobs:
                logger.info(f"[enumerated] --max-jobs {max_jobs} reached; stopping.")
                break

    log_coverage_summary(coverage_lines)
    if totals["closed"] or totals["reopened"]:
        logger.info(f"[enumerated] closure check: {totals['closed']} jobs closed, {totals['reopened']} reopened.")
    return totals


async def run_seeder_async(
    limit_companies: Optional[int],
    max_jobs: Optional[int],
    company_filter: Optional[str],
    concurrency: Optional[int],
    min_domain_delay: float,
    no_push: bool,
    api_url: str,
    db_path: str,
    target_url: Optional[str] = None,
    job_title: Optional[str] = None,
    discovery_only: bool = False,
    fetch_only: bool = False,
    enrich_only: bool = False,
    api_keys: Optional[List[str]] = None,
    verbose: bool = False,
    skip_discovery: bool = False,
    ai_batch_size: int = 8,
    scheduled: bool = False,
    sync_only: bool = False,
    refetch: bool = False,
    tier: str = "all",
):
    session_factory = init_db(db_path)
    metrics = MetricsCollector()
    if not sync_only and prune_raw(session_factory):
        logger.info("Pruned job_raw payloads older than SEEDER_RAW_RETENTION_DAYS.")
    if not target_url:
        # The India gate also covers rows stored before it: out of scope -> 'listed', never fetched, enriched or pushed.
        set_aside = retier_open_rows(session_factory, target_countries(api_url, refresh=True))
        if set_aside:
            logger.info(f"India gate: {set_aside} stored rows out of scope set aside as 'listed'.")

    if sync_only:
        result = push_pending_jobs(session_factory, api_url)
        _report(_sync_summary(result))
        _report(f"DB stats: {get_db_stats(session_factory)}")
        return

    # -------------------------------------------------------------
    # DIRECT URL TEST MODE
    # -------------------------------------------------------------
    if target_url:
        logger.info(f"=== Direct URL Mode: {target_url} ===")
        t_fetch_start = time.perf_counter()
        comp = company_filter or "Target Company"
        title = job_title or "Target Role"
        text, liveness = await fetch_jd_two_tier(target_url, company=comp, title=title)
        fetch_duration = time.perf_counter() - t_fetch_start
        logger.info(f"Fetch result: liveness='{liveness}', length={len(text) if text else 0} chars ({fetch_duration:.2f}s)")

        if fetch_only:
            job = {"fingerprint": compute_job_fingerprint(target_url), "company": comp, "title": title, "url": target_url}
            outcome = save_fetch_result(session_factory, job, text, liveness)
            logger.info(f"Saved to SQLite ({db_path}): {outcome}.")
            return

        if text and liveness == "active":
            slot_pool = build_slot_pool(api_keys)
            logger.info("Extracting structured metadata using Gemma SlotPool...")
            t_ai_start = time.perf_counter()
            try:
                meta = await extract_job_metadata_async(text, title, comp, slot_pool=slot_pool)
            except QuotaExhausted as e:
                logger.error(f"{e}")
                return
            ai_duration = time.perf_counter() - t_ai_start
            logger.info(f"Gemma Extraction completed in {ai_duration:.2f}s")
            logger.info(f"Extracted Metadata:\n{json.dumps(meta, indent=2)}")
        return

    # -------------------------------------------------------------
    # STAGE 2 ONLY: ENRICH-ONLY MODE
    # -------------------------------------------------------------
    if enrich_only:
        logger.info(f"=== Stage 2: Parallel AI Enrichment Mode (Batch Size: {ai_batch_size}) ===")
        print(f"\n📝 Full execution logs streaming to: {_log_file}\n")
        pending_total = count_jobs_for_enrichment(session_factory)
        if max_jobs:
            pending_total = min(pending_total, max_jobs)
        if not pending_total:
            _report("No pending 'fetched' jobs found in SQLite database. All jobs are enriched!")
            if not no_push:
                _report(_sync_summary(push_pending_jobs(session_factory, api_url)))
            _report(f"DB stats: {get_db_stats(session_factory)}")
            return

        slot_pool = build_slot_pool(api_keys)
        if slot_pool.total_slots == 0:
            _report("No valid Gemma API keys configured! Cannot proceed with enrichment.")
            # Closures and re-sightings don't need AI: still write those.
            if not no_push:
                _report(_sync_summary(push_pending_jobs(session_factory, api_url)))
            return

        num_keys = slot_pool.num_keys
        effective_concurrency = slot_pool.total_slots
        logger.info(
            f"Enriching up to {pending_total} jobs from SQLite in batches of {ai_batch_size} with "
            f"{effective_concurrency} parallel workers across {slot_pool.total_slots} slots ({num_keys} API keys)."
        )

        # Rows are read in chunks of 500 and fed through a bounded queue, so the
        # backlog (100k+ descriptions) is never held in memory at once.
        queue: asyncio.Queue = asyncio.Queue(maxsize=effective_concurrency * 2)
        stop = {"quota": False}
        skipped = {"bad": 0}

        async def produce():
            queued = 0
            try:
                for rows in iter_jobs_for_enrichment(session_factory):  # India first, newest first
                    if stop["quota"] or (max_jobs and queued >= max_jobs):
                        break
                    good = []
                    for r in rows:
                        q = assess(r["raw_description"] or "", r["title"], r["company"])
                        if q["ok"]:
                            good.append(r)
                        else:  # junk text: back to 'discovered' to be re-fetched, not sent to the AI
                            save_fetch_result(session_factory, r, None, f"bad:{q['reason']}")
                            skipped["bad"] += 1
                    if max_jobs:
                        good = good[: max_jobs - queued]
                    queued += len(good)
                    for i in range(0, len(good), ai_batch_size):
                        if stop["quota"]:
                            break
                        await queue.put(good[i : i + ai_batch_size])
            finally:
                for _ in range(effective_concurrency):
                    await queue.put(None)

        enriched_sink: List[str] = []
        progress_counter = {"done": 0}
        counter_lock = asyncio.Lock()

        t_enrich_start = time.perf_counter()
        ai_title = f"AI Processing ({slot_pool.total_slots} Slots / {num_keys} Keys, Batch={ai_batch_size})"
        ai_db = LiveDashboard(ai_title, effective_concurrency, pending_total)

        async with httpx.AsyncClient(timeout=150.0) as http_client:
            await asyncio.gather(produce(), *[
                batch_enrich_worker(
                    worker_id=w_id,
                    queue=queue,
                    session_factory=session_factory,
                    slot_pool=slot_pool,
                    http_client=http_client,
                    enriched_sink=enriched_sink,
                    total_count=pending_total,
                    progress_counter=progress_counter,
                    counter_lock=counter_lock,
                    live_dashboard=ai_db,
                    metrics=metrics,
                    verbose=verbose,
                    stop=stop,
                )
                for w_id in range(1, effective_concurrency + 1)
            ])
            ai_db.finish()

        total_enrich_dur = time.perf_counter() - t_enrich_start
        render_ai_metrics_report(metrics, slot_pool, total_elapsed=total_enrich_dur)
        if skipped["bad"]:
            logger.info(f"{skipped['bad']} rows failed the quality check and went back to 'discovered' for a re-fetch.")
        if stop["quota"]:
            msg = f"AI quota exhausted, {count_jobs_for_enrichment(session_factory)} jobs left 'fetched' for the next run."
            logger.warning(msg)
            print(msg)

        if not no_push:
            logger.info(f"Pushing enriched jobs to {api_url} in batches of 50 ({len(enriched_sink)} from this run, plus any still queued)...")
            _report(_sync_summary(push_pending_jobs(session_factory, api_url)))
        else:
            _report(f"Enrichment completed: {len(enriched_sink)} jobs saved locally in SQLite.")

        _report(f"=== Enrichment completed. DB stats: {get_db_stats(session_factory)} ===")
        return

    # -------------------------------------------------------------
    # STAGE 1 / FULL PIPELINE: DISCOVERY & FETCHING
    # -------------------------------------------------------------
    # JD tiers for this run: the target countries (tier 2), and tier-3 listings
    # someone asked for (jd_requests table + the hosted API), requeued to fetch.
    targets = target_countries(api_url, refresh=True)
    requeued = apply_jd_requests(session_factory, remote_jd_requests(api_url))
    logger.info(f"JD tiers: target countries {sorted(targets) or 'none'}; {requeued} requested listings requeued.")
    default_conc = int(os.environ.get("SEEDER_CONCURRENCY", "20"))
    effective_concurrency = concurrency or default_conc

    if refetch:
        # Re-fetch rows whose last fetch failed (or that were requeued) straight
        # from SQLite: no board discovery, no AI.
        fetch_only = True
        companies = company_filter.split(",") if company_filter else None
        delta_jobs = split_by_tier(session_factory, get_jobs_to_refetch(session_factory, companies, max_jobs, key=fetch_priority))
        logger.info(f"=== Refetch: {len(delta_jobs)} 'discovered' rows (Concurrency: {effective_concurrency}) ===")
        print(f"\n📝 Full execution logs streaming to: {_log_file}\n")
        if not delta_jobs:
            _report(f"Nothing to refetch. | log: {_log_file}")
            return
    else:
        all_targets = load_all_providers("providers.json", tier=tier)
        if not all_targets:
            logger.error("No targets available. Exiting.")
            return

        if company_filter:
            c_list = [c.strip().lower() for c in company_filter.split(",")]; targets = [t for t in all_targets if t.get("company", "").lower() in c_list]
            if not targets:
                logger.error(f"Company '{company_filter}' not found in providers.json")
                return
        elif limit_companies:
            targets = all_targets[:limit_companies]
        else:
            targets = all_targets

        if scheduled and not company_filter:
            targets = select_scheduled_targets(targets, get_company_runs(session_factory))

        # Enumerated boards go through their own memory-bounded batch pipeline;
        # the curated path below is unchanged.
        enum_targets = [t for t in targets if t.get("tier") == "enumerated"]
        targets = [t for t in targets if t.get("tier") != "enumerated"]
        if enum_targets:
            print(f"\n📝 Full execution logs streaming to: {_log_file}\n")
            await run_enumerated_batches(
                enum_targets,
                session_factory,
                metrics,
                concurrency=effective_concurrency,
                min_domain_delay=min_domain_delay,
                fetch_only=fetch_only,
                discovery_only=discovery_only,
                max_jobs=max_jobs,
                api_keys=api_keys,
            )
        if not targets:
            render_fetch_failure_table(metrics)
            if not fetch_only and not discovery_only and not no_push:
                _report(_sync_summary(push_pending_jobs(session_factory, api_url)))
            _report(f"=== Sweep completed. DB stats: {get_db_stats(session_factory)} ===")
            return

        logger.info(
            f"=== Starting Seeder (Mode: {'Fetch-Only' if fetch_only else 'Full Pipeline'}, "
            f"Concurrency: {effective_concurrency}) ==="
        )
        logger.info(f"Loaded {len(targets)} target companies for discovery sweep.")
        print(f"\n📝 Full execution logs streaming to: {_log_file}\n")

        # Phase 1: Parallel Unfiltered Board Discovery
        cache_file = Path(db_path).parent / "discovered_jobs.json"
        discovered_jobs: List[Dict] = []

        if skip_discovery and cache_file.exists():
            logger.info(f"Skipping board discovery (--skip-discovery): loading cached listings from {cache_file}...")
            try:
                with open(cache_file, "r") as f:
                    cached_data = json.load(f)
                if company_filter:
                    discovered_jobs = [j for j in cached_data if j.get("company", "").lower() in c_list]
                elif limit_companies:
                    allowed_comps = set(t.get("company") for t in targets)
                    discovered_jobs = [j for j in cached_data if j.get("company") in allowed_comps]
                else:
                    discovered_jobs = cached_data
                logger.info(f"⚡ Loaded {len(discovered_jobs):,} jobs from local discovery cache in 0.1s.")
            except Exception as e:
                logger.warning(f"Failed to read discovery cache: {e}. Falling back to live discovery.")
                discovered_jobs = []

        if not discovered_jobs:
            t_discovery_start = time.perf_counter()
            logger.info(f"Initiating parallel discovery across {len(targets)} companies with concurrency {effective_concurrency}...")

            discovery_db = LiveDashboard("Jobs Pulling (Board Discovery)", effective_concurrency, len(targets))
            target_queue = asyncio.Queue()
            for idx, target in enumerate(targets, 1):
                target_queue.put_nowait((idx, target))

            discovery_lock = asyncio.Lock()
            # A transport:"browser" company makes its bridge process launch its own
            # Chromium (JD fetching shares one browser via tabs; board discovery
            # does not), so only a few of those run at once.
            browser_discovery_sem = asyncio.Semaphore(int(os.environ.get("SEEDER_BROWSER_DISCOVERY_CONCURRENCY", "3")))
            close_after = int(os.environ.get("SEEDER_CLOSE_AFTER_MISSES", "2"))
            close_after_hours = float(os.environ.get("SEEDER_CLOSE_AFTER_HOURS", "24"))
            closure_totals = {"closed": 0, "reopened": 0}
            coverage_lines: List[str] = []

            async def discovery_worker(worker_id: int):
                while True:
                    item = await target_queue.get()
                    if item is None:
                        discovery_db.update_worker(worker_id, "Idle")
                        target_queue.task_done()
                        break
                    idx, target = item
                    company = target.get("company", "Unknown")
                    discovery_db.update_worker(worker_id, f"🔍 Scraping: {company[:30]}")
                    discovery_db.render()
                    t_co_start = time.perf_counter()
                    try:
                        if target.get("transport") == "browser":
                            async with browser_discovery_sem:
                                raw_jobs = await asyncio.to_thread(scrape_provider_unfiltered, target)
                        else:
                            raw_jobs = await asyncio.to_thread(scrape_provider_unfiltered, target)
                        co_duration = time.perf_counter() - t_co_start
                        out_jobs = []
                        for j in raw_jobs:
                            u = j.get("url")
                            t = j.get("title")
                            if u and t:
                                fp = compute_job_fingerprint(u)
                                j["fingerprint"] = fp
                                j["company"] = company
                                j["provider"] = target.get("provider", "generic")
                                if target.get("skip_jd_fetch") or j.get("skip_jd_fetch"):
                                    j["skip_jd_fetch"] = True
                                if target.get("retriever") == "playwright" or target.get("force_playwright"):
                                    j["force_playwright"] = True
                                out_jobs.append(j)
                        await metrics.record_discovery(company, len(out_jobs))
                        # Closure detection: only when the board answered with jobs, so an
                        # outage or a blocked run never closes anything.
                        if out_jobs:
                            seen_fps = {j["fingerprint"]: j.get("location") for j in out_jobs}
                            delta = await asyncio.to_thread(
                                record_company_sightings, session_factory, company, seen_fps, close_after, close_after_hours
                            )
                            closure_totals["closed"] += delta["closed"]
                            closure_totals["reopened"] += delta["reopened"]
                        async with discovery_lock:
                            discovered_jobs.extend(out_jobs)
                        await asyncio.to_thread(record_company_run, session_factory, company, len(out_jobs), co_duration, bool(out_jobs))
                        warn = await asyncio.to_thread(account_crawl, session_factory, target, raw_jobs, co_duration, bool(out_jobs))
                        if warn:
                            coverage_lines.append(warn)
                        if out_jobs:
                            has, only = (await asyncio.to_thread(
                                company_presence_map, session_factory, [company],
                                [(company, j.get("location")) for j in out_jobs])).get(company, (False, False))
                            # A row set aside after its JD was read (need_jd on its location alone) stays set aside.
                            await asyncio.to_thread(promote_listed, session_factory, company, lambda loc: 3 if india_gate(
                                loc, company_india_only=only) == "need_jd" else jd_tier(loc, target_countries(), None, None, has, only))
                        discovery_db.update_worker(worker_id, f"✅ {company[:20]}: {len(out_jobs)} jobs ({co_duration:.1f}s)")
                    except Exception as e:
                        await asyncio.to_thread(record_company_run, session_factory, company, 0, time.perf_counter() - t_co_start, False)
                        await asyncio.to_thread(account_crawl, session_factory, target, [], time.perf_counter() - t_co_start, False)
                        discovery_db.update_worker(worker_id, f"❌ {company[:20]}: error ({str(e)[:20]})")
                    finally:
                        discovery_db.increment_done()
                        discovery_db.set_extra_info(f"Jobs Found: {len(discovered_jobs):,}")
                        discovery_db.render()
                        target_queue.task_done()

            disc_workers = [asyncio.create_task(discovery_worker(w)) for w in range(1, effective_concurrency + 1)]
            await target_queue.join()
            for _ in disc_workers:
                await target_queue.put(None)
            await asyncio.gather(*disc_workers)
            discovery_db.finish()

            total_disc_time = time.perf_counter() - t_discovery_start
            log_coverage_summary(coverage_lines)
            if closure_totals["closed"] or closure_totals["reopened"]:
                logger.info(
                    f"Closure check: {closure_totals['closed']} jobs marked closed "
                    f"(missing from their board for {close_after} runs), {closure_totals['reopened']} reopened."
                )
            logger.info(
                f"Discovery complete: {len(discovered_jobs)} total active jobs across "
                f"{len(targets)} companies in {total_disc_time:.2f}s."
            )

            # Cache discovered jobs for instant restarts
            if discovered_jobs and not company_filter and not limit_companies and not scheduled:
                try:
                    cache_file.parent.mkdir(parents=True, exist_ok=True)
                    with open(cache_file, "w") as f:
                        json.dump(discovered_jobs, f)
                    logger.info(f"Cached {len(discovered_jobs):,} discovered jobs to {cache_file}.")
                except Exception as e:
                    logger.warning(f"Failed to cache discovered jobs: {e}")
        if not discovered_jobs:
            logger.info("No jobs discovered. Exiting.")
            return
        if discovery_only:
            logger.info(f"=== Discovery Only completed. Exiting before JD pull. ===")
            return

        # Phase 2: Deduplication against Local SQLite
        all_fps = [j["fingerprint"] for j in discovered_jobs]
        existing_local_fps = get_existing_fingerprints(session_factory, all_fps)
        logger.info(f"Local SQLite cache contains {len(existing_local_fps)} of these jobs.")
        delta_jobs = [j for j in discovered_jobs if j["fingerprint"] not in existing_local_fps]

        # Phase 3: Deduplication against Central Registry (if pushing and not fetch-only)
        if not no_push and not fetch_only and delta_jobs:
            logger.info(f"Checking {len(delta_jobs)} candidate jobs against central registry: {api_url}")
            delta_fps = [j["fingerprint"] for j in delta_jobs]
            remote_status = check_remote_fingerprints(delta_fps, api_url)
            indexed_remote_fps = set(remote_status.get("indexed", {}).keys())
            logger.info(f"Central registry returned {len(indexed_remote_fps)} pre-indexed jobs.")
            delta_jobs = [j for j in delta_jobs if j["fingerprint"] not in indexed_remote_fps]

        delta_jobs = split_by_tier(session_factory, delta_jobs)
        if max_jobs and delta_jobs:
            delta_jobs = order_fetch_queue(delta_jobs)[:max_jobs]

        logger.info(f"Jobs requiring processing/ingestion: {len(delta_jobs)}")
        if not delta_jobs:
            logger.info("All discovered jobs are already in database! Done.")
            return

    # Phase 4: Concurrent Worker Ingestion
    t_phase_start = time.perf_counter()
    slot_pool = None
    if not fetch_only:
        slot_pool = build_slot_pool(api_keys)

    delta_jobs = order_fetch_queue(delta_jobs)
    queue = asyncio.Queue()
    for j in delta_jobs:
        queue.put_nowait(j)

    rate_limiter = DomainRateLimiter(min_delay_seconds=min_domain_delay)
    slot_sampler = make_slot_sampler(session_factory)
    enriched_sink: List[Dict] = []
    progress_counter = {"done": 0}
    counter_lock = asyncio.Lock()

    worker_mode = "fetch_only" if fetch_only else "all"
    phase_title = "JD Pulling (Content Fetch)" if fetch_only else "AI Processing (Gemma SlotPool)"
    phase_db = LiveDashboard(phase_title, effective_concurrency, len(delta_jobs))

    async with httpx.AsyncClient(timeout=150.0) as http_client:
        workers = []
        for w_id in range(1, effective_concurrency + 1):
            w = asyncio.create_task(
                job_worker(
                    worker_id=w_id,
                    queue=queue,
                    rate_limiter=rate_limiter,
                    session_factory=session_factory,
                    slot_pool=slot_pool,
                    http_client=http_client,
                    enriched_sink=enriched_sink,
                    total_count=len(delta_jobs),
                    progress_counter=progress_counter,
                    counter_lock=counter_lock,
                    mode=worker_mode,
                    live_dashboard=phase_db,
                    metrics=metrics,
                    verbose=verbose,
                    slot_sampler=slot_sampler,
                )
            )
            workers.append(w)

        await queue.join()
        for _ in workers:
            await queue.put(None)
        await asyncio.gather(*workers)
        phase_db.finish()

    render_fetch_failure_table(metrics)

    # Render AI report if AI enrichment took place
    if not fetch_only:
        total_ai_time = time.perf_counter() - t_phase_start
        render_ai_metrics_report(metrics, slot_pool, total_elapsed=total_ai_time)

    # Phase 5: Push to Central API
    if not fetch_only:
        if no_push:
            logger.info(f"Push disabled (--no-push): {len(enriched_sink)} jobs saved locally in SQLite.")
        else:
            logger.info(f"Pushing enriched jobs to {api_url} in batches of 50 ({len(enriched_sink)} from this run, plus any still queued)...")
            _report(_sync_summary(push_pending_jobs(session_factory, api_url)))

    _report(f"=== Sweep completed. DB stats: {get_db_stats(session_factory)} ===")


def main():
    if os.environ.get("CRAWLER_MODE") == "selfhost":  # the self-hosted crawler loop, never the hosted pipeline
        import selfhost_runner
        return selfhost_runner.main()
    parser = argparse.ArgumentParser(description="User 0 Genesis Seeder Engine")
    parser.add_argument("--limit", type=int, default=None, help="Limit number of companies to scrape")
    parser.add_argument("--max-jobs", type=int, default=None, help="Limit total jobs to process")
    parser.add_argument("--company", type=str, default=None, help="Filter for single company name (e.g. 'Meesho', 'TCS')")
    parser.add_argument("--tier", type=str, choices=("curated", "enumerated", "seeded", "all"), default="all",
                        help="Board tier to run: curated (providers.json), enumerated (providers-enumerated.json), seeded (providers-seeded.json, opt-in: never part of all), or all (default)")
    parser.add_argument("--concurrency", type=int, default=int(os.environ.get("SEEDER_CONCURRENCY", "20")), help="Number of concurrent workers (default: 20)")
    parser.add_argument("--domain-delay", type=float, default=float(os.environ.get("SEEDER_DOMAIN_DELAY", "1.0")), help="Minimum delay between requests to same domain in seconds")
    
    # Pipeline stages
    parser.add_argument("--discovery-only", action="store_true", help="Stage 1a: Only discover URLs, do not pull JD content")
    parser.add_argument("--fetch-only", action="store_true", help="Stage 1: Crawl boards, fetch full JDs, save to SQLite with status='fetched' (0 AI calls)")
    parser.add_argument("--enrich-only", action="store_true", help="Stage 2: Read 'fetched' jobs from SQLite and enrich in parallel across Gemma SlotPool")
    parser.add_argument("--refetch", action="store_true", help="Re-fetch 'discovered' rows (failed or requeued fetches) from SQLite, honouring --company/--max-jobs; no discovery, no AI")

    # API Keys & Models
    parser.add_argument("--api-keys", type=str, default=None, help="Comma-separated Gemma API keys (overrides GEMMA_API_KEYS env); models come from GEMINI_MODELS")

    # Central API & Database
    parser.add_argument("--no-push", action="store_true", help="Save locally in SQLite only, skip pushing to central API")
    parser.add_argument("--api-url", type=str, default=os.environ.get("CENTRAL_API_URL", "https://api.careeragent.fyi"), help="Central API endpoint")
    parser.add_argument("--db-path", type=str, default=os.environ.get("DATABASE_PATH", ".data/seeder.db"), help="Path to local SQLite database")

    # Direct URL testing
    parser.add_argument("--url", type=str, default=None, help="Directly test a single job URL")
    parser.add_argument("--title", type=str, default="Job Role", help="Job title for --url testing")

    # Benchmarking
    parser.add_argument("--benchmark", type=str, default=None, help="Run Playwright concurrency benchmark on specified tiers (e.g. '2,4,6,8,10')")

    # Fast resume / Skip Phase 1
    parser.add_argument("--skip-discovery", action="store_true", help="Skip Phase 1 board discovery and resume using cached listings from .data/discovered_jobs.json")

    # Logging output
    parser.add_argument("--scheduled", action="store_true", help="Hourly mode: skip heavy boards except every SEEDER_HEAVY_EVERY_HOURS hours, and don't overwrite the discovery cache")
    parser.add_argument("--sync-only", action="store_true", help="Only write queued results to the central store (Postgres when DATABASE_URL is set, else the API) and exit")
    parser.add_argument("--verbose", action="store_true", help="Print verbose raw per-job logs instead of live dashboard")

    # AI Batching
    parser.add_argument("--ai-batch-size", type=int, default=int(os.environ.get("AI_BATCH_SIZE", "8")), help="Batch size of jobs per AI extraction request (default: 8)")

    args = parser.parse_args()

    if not (args.enrich_only or args.sync_only):
        # A broken config/ file (jd_rules, cleaning, quality) stops the run here,
        # not after it has silently mis-extracted a night's worth of postings.
        from scripts.validate_rules import check_or_exit
        check_or_exit()

    if args.benchmark is not None:
        from fetcher.benchmark import run_benchmark
        tiers = [int(x.strip()) for x in args.benchmark.split(",") if x.strip().isdigit()]
        if not tiers:
            tiers = [2, 4, 6, 8, 10]
        asyncio.run(run_benchmark(tiers))
        return

    parsed_keys = None
    if args.api_keys:
        parsed_keys = [k.strip() for k in args.api_keys.split(",") if k.strip()]

    asyncio.run(run_seeder_async(
        limit_companies=args.limit,
        max_jobs=args.max_jobs,
        company_filter=args.company,
        concurrency=args.concurrency,
        min_domain_delay=args.domain_delay,
        no_push=args.no_push,
        api_url=args.api_url,
        db_path=args.db_path,
        target_url=args.url,
        job_title=args.title,
        discovery_only=args.discovery_only,
        fetch_only=args.fetch_only,
        enrich_only=args.enrich_only,
        api_keys=parsed_keys,
        verbose=args.verbose,
        skip_discovery=args.skip_discovery,
        ai_batch_size=args.ai_batch_size,
        scheduled=args.scheduled,
        sync_only=args.sync_only,
        refetch=args.refetch,
        tier=args.tier,
    ))


if __name__ == "__main__":
    main()
