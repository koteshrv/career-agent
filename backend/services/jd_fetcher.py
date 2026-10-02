import asyncio
import hashlib
import json
import logging
import re
import subprocess
from pathlib import Path
from typing import Optional, Tuple

import httpx

logger = logging.getLogger(__name__)

# Standard browser User-Agent for fast HTTP requests
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

# --- Job fingerprint -----------------------------------------------------------
# fingerprint = sha256(canonical_url). Shared rule with career-agent-api
# (src/app.ts canonicalizeJobUrl) and career-agent-seeder (fetcher/fingerprint.py);
# tests/fingerprint-vectors.json is the same file in all three repos. Works on the
# raw string, so every implementation produces identical bytes:
#   1. trim; 2. lowercase scheme + authority; 3. drop trailing "/" from the path;
#   4. drop utm_* / gh_src / source / ref / refId / trackingId query params
#      (case-insensitive), keep the rest raw and in order;
#   5. keep the fragment only when it contains "/" (a client-side route such as
#      "#detail/job/123"); drop plain anchors ("#apply").
_TRACKING_KEYS = frozenset({"gh_src", "source", "ref", "refid", "trackingid"})
_ORIGIN_RE = re.compile(r"^([A-Za-z][A-Za-z0-9+.\-]*://[^/]*)(.*)$", re.DOTALL)


def _is_tracking_param(key: str) -> bool:
    k = key.lower()
    return k.startswith("utm_") or k in _TRACKING_KEYS


def canonicalize_url(url: str) -> str:
    s = (url or "").strip()
    if not s:
        return ""
    s, _, fragment = s.partition("#")
    s, _, query = s.partition("?")
    m = _ORIGIN_RE.match(s)
    origin, path = (m.group(1).lower(), m.group(2)) if m else ("", s)
    out = origin + path.rstrip("/")
    kept = [p for p in query.split("&") if p and not _is_tracking_param(p.split("=", 1)[0])]
    if kept:
        out += "?" + "&".join(kept)
    if "/" in fragment:
        out += "#" + fragment
    return out

def normalize_title(title: str) -> str:
    """
    Normalizes a job title: lowercases, collapses whitespace,
    and strips common requisition/location tags in parentheses or trailing hyphens.
    """
    if not title:
        return ""
    t = title.lower().strip()
    # Strip (Req #1234), (Remote), (Hybrid), [F/M], etc.
    t = re.sub(r"[\(\[\{].*?[\)\]\}]", "", t)
    # Strip trailing delimiters/hyphens
    t = re.sub(r"[\s\-_|/]+$", "", t)
    t = re.sub(r"^\s*[\-_|/]+", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t

def compute_job_fingerprint(url: str) -> str:
    """A job's identity: sha256 of its canonical URL (the title is not part of it)."""
    return hashlib.sha256(canonicalize_url(url).encode("utf-8")).hexdigest()

def classify_liveness(text: str) -> str:
    """
    Classifies fetched posting text as 'active' | 'expired' | 'uncertain'.
    """
    if not text:
        return "expired"
    t = text.lower()
    if "404 not found" in t or "410 gone" in t or "page not found" in t:
        return "expired"

    expired_phrases = [
        "no longer available",
        "no longer accepting applications",
        "job has been filled",
        "job is closed",
        "position is closed",
        "position has been filled",
        "we are no longer hiring for this role",
    ]
    if any(p in t for p in expired_phrases):
        return "expired"

    if len(text.strip()) < 150:
        return "expired"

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
                        # Strip HTML tags from description
                        clean_desc = re.sub(r"<[^>]+>", " ", desc)
                        return re.sub(r"\s+", " ", clean_desc).strip()
        except Exception:
            pass

    # 2. Universal HTML strip
    # Remove script, style, nav, header, footer
    cleaned = re.sub(r"<(script|style|nav|header|footer|svg|noscript)[^>]*>.*?</\1>", " ", html, flags=re.DOTALL | re.IGNORECASE)
    # Remove all remaining HTML tags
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
            return (text, liveness) if text and len(text) >= 150 else (None, "uncertain")
    except Exception as e:
        logger.warning(f"Fast HTTP fetch failed for {url}: {e}")
        return None, "uncertain"

def fetch_jd_playwright_sync(url: str, timeout: int = 30) -> Tuple[Optional[str], str]:
    """
    Tier 2: Headless Playwright fallback for SPA shells or bot checks.
    Runs Node playwright helper inside `sources/fetch-playwright.mjs`.
    """
    script_path = Path(__file__).parent.parent.parent / "sources" / "fetch-playwright.mjs"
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
        text = data.get("text", "")
        liveness = data.get("liveness", classify_liveness(text))
        return (text, liveness) if text and len(text) >= 150 else (None, liveness)
    except subprocess.TimeoutExpired:
        logger.warning(f"Playwright timed out after {timeout}s on {url}")
        return None, "uncertain"
    except Exception as e:
        logger.error(f"Playwright fallback error for {url}: {e}")
        return None, "uncertain"

async def fetch_jd_two_tier(url: str, allow_playwright: bool = True) -> Tuple[Optional[str], str]:
    """
    Orchestrates the 2-Tier content fetch:
    1. Tries Fast HTTP first.
    2. If HTTP fails, returns an SPA shell, or uncertain content, falls back to Playwright.
    """
    # Tier 1: Fast HTTP
    text, liveness = await fetch_jd_http(url)
    if text and liveness == "active":
        return text, liveness

    if not allow_playwright:
        return text, liveness

    # Tier 2: Playwright Fallback
    logger.info(f"[Fetcher] Fast HTTP inconclusive for {url} ({liveness}). Invoking Playwright fallback...")
    text, liveness = await asyncio.to_thread(fetch_jd_playwright_sync, url)
    return text, liveness
