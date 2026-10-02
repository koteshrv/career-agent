"""
fetcher/jd_fetcher.py — Two-tier content retrieval (Fast HTTP + Playwright fallback)
"""

import asyncio
import atexit
import hashlib
import json
import logging
import os
import re
import subprocess
from pathlib import Path
from typing import Optional, Set, Tuple
from urllib.parse import urlparse, parse_qs, urlencode, urlunparse

import httpx

logger = logging.getLogger(__name__)

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

def canonicalize_url(url: str) -> str:
    """
    Normalizes a job URL by stripping tracking parameters, hash anchors,
    and trailing slashes to guarantee deterministic cross-client matching.
    """
    if not url:
        return ""
    try:
        parsed = urlparse(url.strip())
        # keep_blank_values: a MyNextHire link's whole job context is one
        # percent-encoded key with no "=" ("?src%3Dcareers%26p%3D..."), which
        # parse_qs otherwise drops, collapsing every posting to the bare path.
        query_params = parse_qs(parsed.query, keep_blank_values=True)
        # "jobId" is not tracking: on careers.ibm.com it is the only thing that
        # tells postings apart (stripping it turned 508 IBM jobs into 143).
        clean_params = {
            k: v for k, v in query_params.items()
            if not (k.startswith("utm_") or k in {"gh_src", "source", "ref", "refId", "trackingId"})
        }
        clean_query = urlencode(clean_params, doseq=True)
        path = parsed.path.rstrip("/")
        # A fragment that is a client-side route (RippleHire "#detail/job/123",
        # KPIT "#/Career Portal/45") IS the posting's identity: dropping it
        # collapsed every job on such a board into one URL, and same-titled
        # jobs into one fingerprint (Axis Bank: 10,334 jobs -> 670). Plain
        # in-page anchors ("#apply") are still dropped.
        fragment = parsed.fragment if "/" in parsed.fragment else ""
        clean_url = urlunparse((parsed.scheme.lower(), parsed.netloc.lower(), path, "", clean_query, fragment))
        return clean_url
    except Exception:
        return url.strip().rstrip("/")

def normalize_title(title: str) -> str:
    """
    Normalizes a job title: lowercases, collapses whitespace,
    and strips common requisition/location tags in parentheses.
    """
    if not title:
        return ""
    t = title.lower().strip()
    t = re.sub(r"[\(\[\{].*?[\)\]\}]", "", t)
    t = re.sub(r"[\s\-_|/]+$", "", t)
    t = re.sub(r"^\s*[\-_|/]+", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t

def compute_job_fingerprint(url: str, title: str) -> str:
    """
    Computes deterministic SHA-256 canonical job fingerprint.
    Identical across any node discovering the same posting.
    """
    c_url = canonicalize_url(url)
    n_title = normalize_title(title)
    seed = f"{c_url}|{n_title}".encode("utf-8")
    return hashlib.sha256(seed).hexdigest()

def classify_liveness(text: str) -> str:
    """
    Classifies fetched posting text as 'active' or 'uncertain'.
    Rule: Never classify as 'expired' based on JD text body; only HTTP 404/410 can expire.
    If the text looks like a bot challenge or is empty, return 'uncertain'.
    Otherwise return 'active'.
    """
    if not text or not text.strip():
        return "uncertain"
    t = text.lower()

    # Bot detection challenges (Fast HTTP should reject these so Playwright runs)
    bot_challenges = [
        "security service to protect against malicious bots",
        "performing security verification",
        "verifies you are not a bot",
        "attention required! | cloudflare",
        "please enable javascript and cookies",
        "just a moment...",
        "access denied",
        "pardon our interruption",
        "press and hold to confirm",
        "encountered an error trying to load that page",
        "we apologize, we’ve encountered an error",
        "request unsuccessful. incapsula incident id",
    ]
    if any(b in t for b in bot_challenges):
        return "uncertain"

    return "active"

def extract_text_from_html(html: str) -> str:
    """
    Extracts readable text from HTML:
    1. Looks for Schema.org JobPosting in JSON-LD first.
    2. Strips script/style/nav/header/footer tags.
    """
    if not html:
        return ""
    # 1. JSON-LD check
    json_ld_matches = re.finditer(r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html, re.DOTALL | re.IGNORECASE)
    for m in json_ld_matches:
        try:
            data = json.loads(m.group(1).strip())
            items = data if isinstance(data, list) else [data]
            for item in items:
                if isinstance(item, dict) and item.get("@type") == "JobPosting":
                    desc = item.get("description", "")
                    if desc and len(desc.strip()) > 50:
                        clean_desc = re.sub(r"<[^>]+>", " ", desc)
                        return re.sub(r"\s+", " ", clean_desc).strip()
        except Exception:
            pass

    # 2. Universal HTML strip
    cleaned = re.sub(r"<(script|style|nav|header|footer|svg|noscript)[^>]*>.*?</\1>", " ", html, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()

async def fetch_jd_http(url: str, timeout: float = 15.0) -> Tuple[Optional[str], str]:
    """
    Tier 1: Fast asynchronous HTTP content retrieval.
    Returns (clean_text, liveness_status).
    """
    headers = {
        "User-Agent": BROWSER_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        async with httpx.AsyncClient(headers=headers, follow_redirects=True, timeout=timeout) as client:
            resp = await client.get(url)
            if resp.status_code in (404, 410):
                return None, "expired"
            if resp.status_code != 200:
                logger.warning(f"HTTP {resp.status_code} for {url}")
                return None, "uncertain"

            text = extract_text_from_html(resp.text)
            liveness = classify_liveness(text)
            return (text, liveness) if text and len(text) >= 150 and liveness != "expired" else (None, "uncertain")
    except Exception as e:
        logger.warning(f"Fast HTTP fetch failed for {url}: {e}")
        return None, "uncertain"

BROWSER_SERVICE_URL = os.getenv("BROWSER_SERVICE_URL", "http://127.0.0.1:9228")
_browser_service_process: Optional[subprocess.Popen] = None
_browser_service_lock = asyncio.Lock()

def stop_browser_service():
    """Cleanly terminates the background browser-service process if started by Python."""
    global _browser_service_process
    if _browser_service_process and _browser_service_process.poll() is None:
        try:
            logger.info("Stopping persistent Playwright browser service...")
            _browser_service_process.terminate()
            _browser_service_process.wait(timeout=5)
        except Exception:
            _browser_service_process.kill()
        _browser_service_process = None

atexit.register(stop_browser_service)

async def is_browser_service_healthy() -> bool:
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(f"{BROWSER_SERVICE_URL}/health")
            return resp.status_code == 200
    except Exception:
        return False

async def ensure_browser_service() -> bool:
    """
    Ensures that the persistent browser-service daemon is running.
    Spawns `node sources/browser-service.mjs` if not already running.
    """
    global _browser_service_process
    if await is_browser_service_healthy():
        return True

    async with _browser_service_lock:
        if await is_browser_service_healthy():
            return True

        script_path = Path(__file__).parent.parent / "sources" / "browser-service.mjs"
        if not script_path.exists():
            logger.error(f"Browser service script not found at {script_path}")
            return False

        try:
            logger.info(f"Starting persistent browser service from {script_path}...")
            _browser_service_process = subprocess.Popen(
                ["node", str(script_path)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                start_new_session=True,
            )
            for _ in range(24):
                await asyncio.sleep(0.5)
                if await is_browser_service_healthy():
                    logger.info("Persistent Playwright browser service started and healthy.")
                    return True
            logger.warning("Persistent browser service started but failed health check within 12s.")
            return False
        except Exception as e:
            logger.error(f"Failed to start persistent browser service: {e}")
            return False

async def fetch_jd_playwright(url: str, timeout: float = 40.0) -> Tuple[Optional[str], str]:
    """
    Calls the persistent Playwright browser service over HTTP to fetch dynamic SPA content.
    Recycles tabs in the persistent Chromium instance without cold-start overhead.
    Only falls back to sync process if browser daemon itself cannot be started or connected.
    """
    try:
        if not await is_browser_service_healthy():
            await ensure_browser_service()

        async with httpx.AsyncClient(timeout=timeout + 15.0) as client:
            resp = await client.post(
                f"{BROWSER_SERVICE_URL}/fetch",
                json={"url": url, "timeout": int(timeout * 1000)},
            )
            if resp.status_code == 200:
                data = resp.json()
                text = data.get("text", "")
                err = data.get("error")
                if err:
                    logger.warning(f"Browser service returned error for {url}: {err}")
                liveness = classify_liveness(text) if text else "uncertain"
                if liveness == "expired":
                    return None, "expired"
                if text and text.strip() and liveness == "active":
                    return text.strip(), liveness
                return None, "uncertain"
    except Exception as e:
        logger.warning(f"Browser service request failed for {url}: {e}")
        # Only fall back to heavy cold-start sync process if daemon daemon socket itself failed to connect
        if isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)):
            logger.info(f"Browser daemon unavailable; falling back to sync process for {url}...")
            return await asyncio.to_thread(fetch_jd_playwright_sync, url, int(timeout))

    return None, "uncertain"

def fetch_jd_playwright_sync(url: str, timeout: int = 25) -> Tuple[Optional[str], str]:
    """
    Tier 2: Headless Playwright fallback for SPA shells or bot checks.
    Runs Node playwright helper inside `sources/fetch-playwright.mjs`.
    """
    script_path = Path(__file__).parent.parent / "sources" / "fetch-playwright.mjs"
    if not script_path.exists():
        logger.error(f"Playwright helper not found at {script_path}")
        return None, "uncertain"

    try:
        cmd = ["node", str(script_path), url]
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL
        )
        if res.returncode != 0:
            logger.warning(f"Playwright execution returned {res.returncode}: {res.stderr[:200]}")
            return None, "uncertain"

        output = res.stdout.strip()
        if not output:
            return None, "uncertain"

        data = json.loads(output)
        if data.get("error"):
            logger.warning(f"Playwright error for {url}: {data['error']}")
        text = data.get("text", "")
        liveness = classify_liveness(text) if text else "uncertain"
        return (text, liveness) if text and liveness == "active" else (None, "uncertain")
    except subprocess.TimeoutExpired:
        logger.warning(f"Playwright timed out after {timeout}s on {url}")
        return None, "uncertain"
    except Exception as e:
        logger.error(f"Playwright fallback error for {url}: {e}")
        return None, "uncertain"

_playwright_semaphore: Optional[asyncio.Semaphore] = None

def get_playwright_semaphore() -> asyncio.Semaphore:
    """
    Returns a global asyncio Semaphore bounding concurrent Playwright/Chromium instances.
    Configurable via PLAYWRIGHT_CONCURRENCY env var (default: 5 for multi-core headless rendering).
    """
    global _playwright_semaphore
    if _playwright_semaphore is None:
        max_pw = int(os.getenv("PLAYWRIGHT_CONCURRENCY", "5"))
        max_pw = int(os.getenv("PLAYWRIGHT_CONCURRENCY", "8"))
        _playwright_semaphore = asyncio.Semaphore(max_pw)
    return _playwright_semaphore

_failed_http_companies: Set[str] = set()
_failed_http_domains: Set[str] = set()

def mark_http_failed(company: Optional[str] = None, domain: Optional[str] = None):
    if company:
        _failed_http_companies.add(company.lower().strip())
    if domain:
        _failed_http_domains.add(domain.lower().strip())

def is_http_failed(company: Optional[str] = None, domain: Optional[str] = None) -> bool:
    if company and company.lower().strip() in _failed_http_companies:
        return True
    if domain and domain.lower().strip() in _failed_http_domains:
        return True
    return False

async def fetch_jd_two_tier(
    url: str,
    allow_playwright: bool = True,
    force_playwright: bool = False,
    company: Optional[str] = None,
) -> Tuple[Optional[str], str]:
    """
    Orchestrates the 2-Tier content fetch:
    1. If force_playwright is True or company/domain previously failed HTTP, jumps directly to Playwright.
    2. Otherwise, tries Fast HTTP first (<150ms).
    3. If Fast HTTP fails/403/uncertain, remembers company/domain and falls back to Playwright for all remaining jobs.
    """
    domain = urlparse(url).netloc.lower() if url else ""
    if not force_playwright and is_http_failed(company, domain):
        force_playwright = True

    if not force_playwright:
        text, liveness = await fetch_jd_http(url)
        if text and liveness == "active":
            return text, liveness
        if liveness == "expired":
            return None, "expired"
        
        # Fast HTTP was inconclusive, timed out, or bot-blocked (403).
        # Remember this company & domain so ALL remaining jobs skip HTTP and use Playwright directly!
        mark_http_failed(company, domain)
        logger.info(f"[Fetcher] Fast HTTP failed for '{company or domain}'. Auto-routed all subsequent jobs for this company directly to Playwright.")

    if not allow_playwright:
        return None, "uncertain"

    logger.info(f"[Fetcher] {'Direct Playwright' if force_playwright else 'Fast HTTP inconclusive'} for {url}. Invoking Playwright fallback...")
    sem = get_playwright_semaphore()
    async with sem:
        text, liveness = await fetch_jd_playwright(url)
    return text, liveness


