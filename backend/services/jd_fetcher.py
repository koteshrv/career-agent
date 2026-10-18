"""
backend/services/jd_fetcher.py — job-description retrieval: platform detail fetcher,
then plain HTTP, then Playwright. Every candidate text is judged by
backend/services/jd_quality.assess; junk is never returned as an active JD.
(Same flow as career-agent-seeder's fetcher/jd_fetcher.py, minus its persistent
browser-service daemon: Playwright runs through sources/fetch-playwright.mjs.)
"""

import asyncio
import hashlib
import html as html_lib
import json
import logging
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)

# Standard browser User-Agent for fast HTTP requests
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)

_ROOT = Path(__file__).resolve().parents[2]
_SOURCES = _ROOT / "sources"

from backend.services.jd_quality import CAP, assess as _quality_assess, signals as _signals  # noqa: E402


def _assess(text: str, title: str = "", company: str = "") -> dict:
    q = _quality_assess(text, title=title or "", company=company or "")
    get = q.get if isinstance(q, dict) else (lambda k, d=None: getattr(q, k, d))
    return {"ok": bool(get("ok")), "closed": bool(get("closed", False)), "reason": get("reason")}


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
    Legacy coarse classifier: 'active' | 'expired' | 'uncertain'. The fetch flow
    itself now judges text with jd_quality.assess; this remains for callers that
    only need a cheap closed/open check on already-stored text.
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


# ---------------------------------------------------------------------------
# Bot walls: recorded as 'blocked', never retried or worked around.
# ---------------------------------------------------------------------------
_BOT_MARKERS = (
    "attention required! | cloudflare",
    "just a moment...",
    "checking your browser",
    "checking if the site connection is secure",
    "please enable javascript and cookies",
    "performing security verification",
    "verifies you are not a bot",
    "verify you are human",
    "security service to protect against malicious bots",
    "incapsula incident id",
    "pardon our interruption",
    "press and hold to confirm",
    "access denied",
    "you don't have permission to access",
    "are you a robot",
    "captcha-delivery.com",
)


def _is_bot_wall(text: str) -> bool:
    # Challenge pages are short; a long page that mentions "access denied" is a JD.
    t = (text or "").lower()
    return len(t) < 3000 and any(m in t for m in _BOT_MARKERS)


# ---------------------------------------------------------------------------
# HTML -> text
# ---------------------------------------------------------------------------
_MEDIA_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.S | re.I)
_BLOCK_END_RE = re.compile(r"<br\s*/?>|</(?:p|li|div|h[1-6]|tr|ul|ol|section)\s*>", re.I)
_TAG_RE = re.compile(r"<(?:[^>\"']|\"[^\"]*\"|'[^']*')+>")
_LEFTOVER_TAG_RE = re.compile(r"</?(?:p|div|span|li|ul|ol|br|strong|em|h[1-6]|table|tr|td)\b[^>]*>", re.I)

# Containers that hold the JD itself, then generic page landmarks.
_JD_SELECTORS = ", ".join((
    '[data-automation-id="jobPostingDescription"]', '[itemprop="description"]',
    '[id*="job-detail" i]', '[class*="job-detail" i]', '[id*="jobdetail" i]', '[class*="jobdetail" i]',
    '[id*="job-description" i]', '[class*="job-description" i]',
    '[id*="jobdescription" i]', '[class*="jobdescription" i]', '.jd-desc',
))
_MAIN_SELECTORS = 'main, article, [role="main"]'
_CHROME = ("script, style, noscript, template, svg, iframe, nav, header, footer, "
           "[role=navigation], [role=banner], [role=contentinfo]")
_BLOCK_TAGS = ["br", "p", "li", "div", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section"]


def _norm(text: str) -> str:
    text = re.sub(r"[ \t\r\f\v\xa0]+", " ", text)
    return re.sub(r" ?\n[\n ]*", "\n", text).strip()


def html_fragment_to_text(fragment: str) -> str:
    """Markup (possibly entity-escaped, e.g. Greenhouse's `&lt;p&gt;`) -> plain text, uncapped."""
    s = fragment or ""
    for _ in range(2):  # 1st pass reveals escaped tags, 2nd strips them and decodes text entities
        s = html_lib.unescape(_TAG_RE.sub(" ", _BLOCK_END_RE.sub("\n", _MEDIA_RE.sub(" ", s))))
    return _norm(s)


_ESCAPED_MARKUP_RE = re.compile(r"&lt;/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^&]{0,300})?/?&gt;")
_ENTITY_RE = re.compile(r"&(?:[a-zA-Z]{2,8}|#\d{2,6}|#x[0-9a-fA-F]{2,5});")
# Headings that start a list of OTHER postings under the JD (ByteDance "相关职位",
# Accenture "Similar jobs", TCS "Similar jobs from search results", EY/NTT "Find
# similar jobs:"). Case-sensitive on purpose: a heading is capitalised, prose
# ("experience in similar jobs") is not. Same as the seeder's fetcher/jd_fetcher.py.
_RELATED_JOBS_RE = re.compile(
    r"(?:^|\s)(?:Similar [Jj]obs|Related [Jj]obs|Recommended [Jj]obs|Find similar jobs|"
    r"Jobs [Yy]ou [Mm]ay (?:[Aa]lso )?[Ll]ike|People [Aa]lso [Vv]iewed|相关职位|推荐职位)"
)


# Broken Word HTML that reached the text as words (TCS iBegin descriptions):
# `p listparagraphcxsplast="" style="text-indent:-18.0pt;mso-list:l3 level1 lfo4">`,
# `< span style="font-family:"Calibri",sans-serif;...">`, and stray `/p` tokens.
# A lowercase tag name followed by an attribute (`name="` or `name"=""`) up to its `>`.
_MARKUP_FRAGMENT_RE = re.compile(
    r"(?:<\s*)?/?\b(?:p|li|span|div|ul|ol|tr|td|table|font|b|strong|em|h[1-6]|o:p|a|button)\s+"
    r"(?=[\w:-]+\"?=\")[^<>]{0,3000}?>"
    r"|<\s+/?\s*(?:p|li|span|div|ul|ol|br|b|strong|em|font)\s*/?>"
    r"|(?<![\w/.:<])/(?:p|li|span|div|ul|ol)\b>?(?![\w/.])"
)

# Page chrome around the JD in stored page text (the seeder's final_seeder.db, 161k passing rows; same as its fetcher/jd_fetcher.py):
# a site's search bar / saved-jobs nav / job-alert widget / skip link at the start,
# a footer, cookie-consent manager or "leaving this site" notice at the end.
# ponytail: a hand list of the blocks the affix counts surfaced; add a site's block when it shows up.
_LEAD_CHROME = [re.compile(p, re.I) for p in (
    r"^\s*careers job search saved jobs(?: access application)?",  # Accenture, 26k rows
    r"^\s*search jobs job description (?:job alerts link )?apply now",  # Wipro, BMW
    r"^\s*stellen suchen stellenbeschreibung link zu stellenbenachrichtigungen jetzt bewerben",
    # SuccessFactors search bar + "Select how often (in days) to receive an alert: Create Alert"
    r"^[\s\S]{0,5000}(?:to receive an alert|de réception d[’']une alerte|para recibir una alerta)\s*:\s*"
    r"(?:create alert|créer une alerte|crear alerta)?(?:\s*(?:×|apply now\s*»?|start applying with linkedin|start|please wait\.\.\.|postuler|enviar candidatura ahora))*",
    r"^[\s\S]{0,2500}?skip to main content",  # page dump: <title>, cookie banner, then the skip link
    r"^\s*back to jobs search",  # Infosys
    r"^\s*powered by ripplehire",
)]
# Case-sensitive: these are headings and buttons, not prose.
_TAIL_CHROME_RE = re.compile(
    r"(?:Qualification Locations Additional Information About Accenture Important Notice )?Discover where this job fits at"
    r"|(?:Job alert )?Select how often \(in days\) to receive an alert:? ?Create Alert ?×?\s*$"  # the widget at the very end
    r"|×? ?Cookie Consent Manager|Disclaimer Privacy Statement Terms of use"
    r"|By clicking the link above or any third-party link within this posting"
    r"|(?:View more )?Wish to submit your profile for future opportunities\?"
    r"|< Back to search results|View all role\(s\)\s*$"
    r"|JOIN US ON DOWNLOAD OUR APP|Intel’s official careers website\."
)


def _strip_chrome(text: str, title: str, company: str) -> str:
    """
    Cuts known chrome blocks: a leading one only when it carries no JD signal, a
    trailing one past 25%. Only a text that already passes is trimmed, and only
    while the rest still passes: cutting must never turn a page that fails (a
    listing behind "Back to jobs search", a closed notice inside a cookie-banner
    dump) into one that passes. A 4,000-char provider cap is left for the refetch.
    """
    if len(text) == CAP:
        return text
    out = text
    for _ in range(4):  # blocks can stack: a skip link, then the alert widget
        cut = out
        for r in _LEAD_CHROME:
            m = r.search(cut)
            if m and _signals(m.group(0).lower(), 2) < 2:
                cut = cut[m.end():].lstrip(" \t\n|:-»")
        m = _TAIL_CHROME_RE.search(cut, int(len(cut) * 0.25))  # a consent manager can be half the page
        if m:  # footer prose trips JD signals, so the markers themselves must only ever be page footers
            cut = cut[: m.start()].rstrip()
        if cut == out:
            break
        out = cut
    if out == text or not out or not _assess(out, title, company)["ok"] or not _assess(text, title, company)["ok"]:
        return text
    return out


def clean_jd_text(text: Optional[str], title: str = "", company: str = "") -> Optional[str]:
    """
    Normalises a candidate JD before it is judged or stored:
    - entity-escaped markup (Greenhouse `content`, phenom) is decoded and stripped,
      so a complete inline JD is not thrown away as `escaped_html` and refetched;
    - leftover text entities (`&amp;`, 22.8k accepted rows) are decoded;
    - broken Word-HTML attribute fragments and stray `/p` tokens (TCS) are removed;
    - a trailing "Similar jobs / 相关职位" block of other postings is cut, but only
      when it starts past 40% of the text and what is left still passes the quality
      gate on its own (otherwise the text is returned unchanged);
    - known page chrome at the start/end (search bar, job-alert widget, cookie
      consent manager, footer) is cut, also only while the rest passes (_strip_chrome).
    """
    if not text:
        return text
    if _ESCAPED_MARKUP_RE.search(text) or _LEFTOVER_TAG_RE.search(text):
        text = html_fragment_to_text(text)
    elif _ENTITY_RE.search(text):
        text = html_lib.unescape(text)
    if ('="' in text or "/" in text or "< " in text) and _MARKUP_FRAGMENT_RE.search(text):
        text = re.sub(r"[ \t]{2,}", " ", _MARKUP_FRAGMENT_RE.sub(" ", text)).strip()
    m = _RELATED_JOBS_RE.search(text, int(len(text) * 0.4))
    if m:
        head = text[: m.start()].rstrip()
        if head and _assess(head, title, company)["ok"]:
            text = head
    return _strip_chrome(text, title, company)


def _jsonld_description(soup: BeautifulSoup) -> str:
    for tag in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(tag.string or tag.get_text() or "")
        except Exception:
            continue
        items = data if isinstance(data, list) else [data]
        items += [g for i in items if isinstance(i, dict) for g in (i.get("@graph") or [])]
        for item in items:
            if not isinstance(item, dict):
                continue
            types = item.get("@type")
            if "JobPosting" in (types if isinstance(types, list) else [types]):
                desc = item.get("description")
                if isinstance(desc, str) and len(desc.strip()) > 50:
                    return html_fragment_to_text(desc)
    return ""


def _container_text(soup: BeautifulSoup) -> str:
    for el in soup.select(_CHROME):
        el.decompose()
    for el in soup.find_all(_BLOCK_TAGS):
        el.insert_before("\n")

    def largest(selector):
        best = ""
        for el in soup.select(selector):
            if el.name in ("html", "body"):
                continue
            t = _norm(el.get_text())
            if len(t) > len(best):
                best = t
        return best

    for selector in (_JD_SELECTORS, _MAIN_SELECTORS):
        t = largest(selector)
        if len(t) >= 200:
            return t
    return _norm((soup.body or soup).get_text())


def extract_text_from_html(html: str) -> str:
    """
    Readable JD text from a job page: the schema.org JobPosting description when it is
    substantial, else the largest JD container / main landmark, else the page body
    minus site chrome. Line breaks between blocks (list items) are kept.
    """
    if not html:
        return ""
    soup = BeautifulSoup(html, "html.parser")
    ld = _jsonld_description(soup)
    if len(ld) >= 500:
        return ld
    text = _container_text(soup)
    if _LEFTOVER_TAG_RE.search(text):  # the page shows escaped markup as text
        text = html_fragment_to_text(text)
    return ld if len(ld) >= len(text) else text


def redirected_away(url: str, final_url: str) -> bool:
    """
    True when a redirect lost the posting's identity (e.g. a closed vacancy bounced to
    /jobs): the final URL contains neither the original's last path segment nor any of
    its query values (gh_jid=..., id=...). Scheme/host/locale/trailing-slash changes pass.
    """
    if not final_url or final_url.rstrip("/") == (url or "").rstrip("/"):
        return False
    o, f = urlparse(url), urlparse(final_url)
    final = (f.path + "?" + f.query).lower()
    seg = next((p for p in reversed(o.path.lower().split("/")) if p), "")
    ids = [v for kv in o.query.split("&") for v in kv.split("=")[1:] if len(v) >= 4]
    if not seg and not ids:
        return False
    return not ((seg and seg in final) or any(v.lower() in final for v in ids))


# ---------------------------------------------------------------------------
# Tier 1: platform detail fetcher (sources/fetch-detail.mjs)
# ---------------------------------------------------------------------------
_DETAIL_CLI = _SOURCES / "fetch-detail.mjs"
DETAIL_TIMEOUT = float(os.getenv("DETAIL_FETCH_TIMEOUT", "45"))
_detail_rules = None  # None = not asked yet, False = no --list support, else [{"id", "hosts"}]
_detail_rules_lock = asyncio.Lock()


async def _run_node(args: List[str], timeout: float) -> Optional[str]:
    proc = await asyncio.create_subprocess_exec(
        "node", *args, cwd=str(_ROOT),
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        logger.warning(f"[Fetcher] node {Path(args[0]).name} timed out after {timeout}s")
        return None
    if proc.returncode != 0:
        logger.warning(f"[Fetcher] node {Path(args[0]).name} exited {proc.returncode}: "
                       f"{err.decode(errors='replace')[:200]}")
        return None
    return out.decode(errors="replace")


async def _get_detail_rules():
    """`fetch-detail.mjs --list` -> [{"id", "hosts"}], asked once per process."""
    global _detail_rules
    if _detail_rules is not None:  # no lock once known: the lock binds to one event loop
        return _detail_rules
    async with _detail_rules_lock:
        if _detail_rules is None:
            try:
                out = await _run_node([str(_DETAIL_CLI), "--list"], 20)
                parsed = json.loads(out) if out else None
            except Exception:
                parsed = None
            _detail_rules = parsed if isinstance(parsed, list) else False
    return _detail_rules


def _detail_matches(rules: List[dict], host: str, ats_provider: Optional[str]) -> bool:
    for r in rules:
        if not isinstance(r, dict):
            continue
        if ats_provider and r.get("id") == ats_provider:
            return True
        for h in r.get("hosts") or []:
            h = str(h).lower().lstrip("*.")
            if h and (host == h or host.endswith("." + h)):
                return True
    return False


async def fetch_jd_detail(url: str, company: Optional[str] = None, title: str = "",
                          ats_provider: Optional[str] = None) -> Optional[dict]:
    """{"text", "closed", "via"[, "final"]} from a platform detail fetcher, or None when none applies or it fails."""
    if not _DETAIL_CLI.exists():
        return None
    rules = await _get_detail_rules()
    if rules is not False and not _detail_matches(rules, urlparse(url).netloc.lower(), ats_provider):
        return None
    job = {"url": url, "company": company or "", "title": title or "", "ats_provider": ats_provider}
    try:
        out = await _run_node([str(_DETAIL_CLI), json.dumps(job)], DETAIL_TIMEOUT)
        data = json.loads(out) if out else None
    except Exception as e:
        logger.warning(f"[Fetcher] detail fetcher failed for {url}: {e}")
        return None
    if not isinstance(data, dict) or data.get("none") or not (data.get("text") or data.get("closed") or data.get("final")):
        return None
    return data


# ---------------------------------------------------------------------------
# Tier 2: plain HTTP
# ---------------------------------------------------------------------------
async def fetch_jd_http(url: str, timeout: float = 15.0) -> Tuple[Optional[str], str]:
    """
    (text, status): 'active' = got page text (not yet judged), 'expired' = 404/410,
    'blocked' = bot wall / 401 / 403, 'redirected' = bounced off the posting (see
    redirected_away), 'uncertain' = network or other failure.
    """
    headers = {
        "User-Agent": BROWSER_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        async with httpx.AsyncClient(headers=headers, follow_redirects=True, timeout=timeout) as client:
            resp = await client.get(url)
    except Exception as e:
        logger.warning(f"Fast HTTP fetch failed for {url}: {e}")
        return None, "uncertain"
    if resp.status_code in (404, 410):
        return None, "expired"
    if resp.status_code in (401, 403):
        return None, "blocked"
    body = resp.text or ""
    if _is_bot_wall(_norm(_TAG_RE.sub(" ", _MEDIA_RE.sub(" ", body[:20000])))):
        return None, "blocked"
    if resp.status_code != 200:
        logger.warning(f"HTTP {resp.status_code} for {url}")
        return None, "uncertain"
    if resp.history and redirected_away(url, str(resp.url)):
        return None, "redirected"
    text = extract_text_from_html(body)
    return (text, "active") if text else (None, "uncertain")


# ---------------------------------------------------------------------------
# Tier 3: Playwright (sources/fetch-playwright.mjs)
# ---------------------------------------------------------------------------
def _browser_result(data: dict, url: str = "") -> Tuple[Optional[str], str]:
    """Browser JSON ({text, title, statusCode, finalUrl, error}) -> (text, status), same contract as fetch_jd_http."""
    if data.get("error"):
        logger.warning(f"Browser error for {data.get('url')}: {data['error']}")
    code = data.get("statusCode") or 200
    text = (data.get("text") or "").strip()
    if code in (404, 410):
        return None, "expired"
    if code in (401, 403) or _is_bot_wall(f"{data.get('title') or ''}\n{text}"):
        return None, "blocked"
    if url and redirected_away(url, data.get("finalUrl") or ""):
        return None, "redirected"
    return (text, "active") if text else (None, "uncertain")


def fetch_jd_playwright_sync(url: str, timeout: int = 65) -> Tuple[Optional[str], str]:
    """Runs `node sources/fetch-playwright.mjs <url>`; same (text, status) contract as fetch_jd_http."""
    script_path = _SOURCES / "fetch-playwright.mjs"
    if not script_path.exists():
        logger.error(f"Playwright helper not found at {script_path}")
        return None, "uncertain"

    try:
        res = subprocess.run(
            ["node", str(script_path), url],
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
        return _browser_result(json.loads(output), url)
    except subprocess.TimeoutExpired:
        logger.warning(f"Playwright timed out after {timeout}s on {url}")
        return None, "uncertain"
    except Exception as e:
        logger.error(f"Playwright fallback error for {url}: {e}")
        return None, "uncertain"


async def fetch_jd_playwright(url: str, timeout: float = 40.0) -> Tuple[Optional[str], str]:
    """Renders the page in a one-shot headless Chromium; same contract as fetch_jd_http."""
    # +25s covers the helper's own navigation (45s) + render wait (15s) budgets.
    return await asyncio.to_thread(fetch_jd_playwright_sync, url, int(timeout) + 25)


_playwright_semaphore: Optional[asyncio.Semaphore] = None
_playwright_semaphore_loop = None

def get_playwright_semaphore() -> asyncio.Semaphore:
    """Bounds concurrent Playwright processes (PLAYWRIGHT_CONCURRENCY, default 8).
    One per event loop: the sync path runs each batch in its own asyncio.run()."""
    global _playwright_semaphore, _playwright_semaphore_loop
    loop = asyncio.get_running_loop()
    if _playwright_semaphore is None or _playwright_semaphore_loop is not loop:
        _playwright_semaphore = asyncio.Semaphore(int(os.getenv("PLAYWRIGHT_CONCURRENCY", "8")))
        _playwright_semaphore_loop = loop
    return _playwright_semaphore


# ---------------------------------------------------------------------------
# "HTTP gives no usable JD here, go straight to Playwright" rules (.data/scraping_rules.json).
# Keyed per company; a domain key is used only when no company is known and the host
# is not a shared ATS host. Entries expire after RULE_TTL.
# ---------------------------------------------------------------------------
_RULES_FILE = _ROOT / ".data" / "scraping_rules.json"
RULE_TTL = 7 * 24 * 3600
_failed_http_companies: Dict[str, float] = {}
_failed_http_domains: Dict[str, float] = {}

_SHARED_HOSTS = {
    "jobs.lever.co", "jobs.eu.lever.co", "boards.greenhouse.io", "job-boards.greenhouse.io",
    "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io", "jobs.smartrecruiters.com",
    "careers.smartrecruiters.com", "apply.workable.com", "jobs.workable.com", "jobs.ashbyhq.com",
    "jobs.jobvite.com", "ats.rippling.com", "wellfound.com", "www.linkedin.com", "www.naukri.com",
    "in.indeed.com", "www.indeed.com",
}
_SHARED_SUFFIXES = (
    ".myworkdayjobs.com", ".myworkdaysite.com", ".darwinbox.in", ".oraclecloud.com", ".greenhouse.io",
    ".lever.co", ".ashbyhq.com", ".smartrecruiters.com", ".workable.com", ".successfactors.com",
    ".successfactors.eu", ".taleo.net", ".icims.com", ".jobvite.com", ".personio.de", ".personio.com",
    ".recruitee.com", ".breezy.hr", ".bamboohr.com", ".teamtailor.com", ".zohorecruit.com",
    ".zohorecruit.in", ".freshteam.com", ".keka.com", ".ripplehire.com", ".zwayam.com", ".eightfold.ai",
    ".phenompeople.com", ".ultipro.com", ".paylocity.com", ".dayforcehcm.com", ".adp.com", ".csod.com",
    ".pinpointhq.com", ".trakstar.com", ".peoplehum.com", ".linkedin.com", ".naukri.com", ".indeed.com",
)


def is_shared_host(host: str) -> bool:
    host = (host or "").lower().strip()
    return host in _SHARED_HOSTS or host.endswith(_SHARED_SUFFIXES) or ("." + host) in _SHARED_SUFFIXES


def _fresh(entries, now: float, skip=lambda k: False) -> Dict[str, float]:
    """Keeps {key: timestamp} entries younger than RULE_TTL (legacy lists carry no age and are dropped)."""
    if not isinstance(entries, dict):
        return {}
    return {k: float(v) for k, v in entries.items()
            if isinstance(k, str) and isinstance(v, (int, float)) and 0 <= now - v < RULE_TTL and not skip(k)}


def _load_scraping_rules():
    global _failed_http_companies, _failed_http_domains
    _failed_http_companies, _failed_http_domains = {}, {}
    if not _RULES_FILE.exists():
        return
    try:
        data = json.loads(_RULES_FILE.read_text())
    except Exception as e:
        logger.warning(f"Failed to load scraping rules: {e}")
        data = None
    if not isinstance(data, dict):
        data = {}
    now = time.time()
    _failed_http_companies = _fresh(data.get("companies"), now)
    _failed_http_domains = _fresh(data.get("domains"), now, skip=is_shared_host)
    if data != {"companies": _failed_http_companies, "domains": _failed_http_domains}:
        _save_scraping_rules()  # rewrite without stale / legacy / shared-host entries

def _save_scraping_rules():
    try:
        _RULES_FILE.parent.mkdir(parents=True, exist_ok=True)
        _RULES_FILE.write_text(json.dumps(
            {"companies": _failed_http_companies, "domains": _failed_http_domains}, indent=2))
    except Exception as e:
        logger.warning(f"Failed to save scraping rules: {e}")

_load_scraping_rules()


def _rule_target(company: Optional[str], domain: Optional[str]) -> Tuple[Optional[Dict[str, float]], str]:
    if company and company.strip():
        return _failed_http_companies, company.lower().strip()
    d = (domain or "").lower().strip()
    if d and not is_shared_host(d):
        return _failed_http_domains, d
    return None, ""


def mark_http_failed(company: Optional[str] = None, domain: Optional[str] = None):
    table, key = _rule_target(company, domain)
    if table is not None:
        table[key] = time.time()
        _save_scraping_rules()


def is_http_failed(company: Optional[str] = None, domain: Optional[str] = None) -> bool:
    table, key = _rule_target(company, domain)
    if table is None or key not in table:
        return False
    if time.time() - table[key] >= RULE_TTL:
        del table[key]
        return False
    return True


# ---------------------------------------------------------------------------
# Orchestrator
# ---------------------------------------------------------------------------
async def fetch_jd_two_tier(
    url: str,
    allow_playwright: bool = True,
    force_playwright: bool = False,
    company: Optional[str] = None,
    title: str = "",
    ats_provider: Optional[str] = None,
) -> Tuple[Optional[str], str]:
    """
    Detail fetcher -> HTTP -> Playwright. Returns (text, "active") only for text that
    passes jd_quality.assess after clean_jd_text; otherwise (None, "expired" |
    "blocked" | "bad:<reason>" | "uncertain"). A detail answer marked `final` (the
    platform's own record, with no JD in it) stops there as "bad:source_empty":
    the page tiers would render the same nothing. Playwright runs only when HTTP
    gave no passing text; the longest passing text wins.
    """
    passing: List[str] = []
    outcome = "uncertain"  # last informative failure; a later network error does not hide it

    def judge(text: Optional[str], status: str) -> bool:
        """Records one tier's result; True means the posting is closed."""
        nonlocal outcome
        if status == "expired":
            return True
        if status == "blocked":
            outcome = "blocked"
        if status == "redirected":
            outcome = "bad:redirected"
        if not text:
            return False
        text = clean_jd_text(text, title, company or "")
        q = _assess(text, title, company or "")
        if q["closed"]:
            return True
        if q["ok"]:
            passing.append(text)
        else:
            outcome = f"bad:{q['reason'] or 'unknown'}"
        return False

    detail = await fetch_jd_detail(url, company, title, ats_provider)
    if detail:
        if detail.get("closed") or judge(detail.get("text"), "active"):
            return None, "expired"
        if passing:
            return passing[0], "active"
        if detail.get("final"):
            # The detailer read the platform's own record for the posting (what its
            # page renders): no JD there means none on the page either.
            return None, outcome if outcome.startswith("bad:") else "bad:source_empty"

    domain = urlparse(url).netloc.lower() if url else ""
    skip_http = allow_playwright and (force_playwright or is_http_failed(company, domain))
    if not skip_http:
        text, status = await fetch_jd_http(url)
        if judge(text, status):
            return None, "expired"
        if status == "redirected":  # a browser follows the same server redirect
            return None, outcome
        if passing:
            return passing[0], "active"

    if allow_playwright:
        logger.info(f"[Fetcher] Playwright for {url} (HTTP: {'skipped' if skip_http else outcome})")
        async with get_playwright_semaphore():
            text, status = await fetch_jd_playwright(url)
        if judge(text, status):
            return None, "expired"
        if passing and not skip_http:
            mark_http_failed(company, domain)
            logger.info(f"[Fetcher] HTTP gave no usable JD but Playwright did; routing '{company or domain}' to Playwright.")

    if passing:
        return max(passing, key=len), "active"
    return None, outcome
