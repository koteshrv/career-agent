"""
fetcher/jd_fetcher.py — job-description retrieval: platform detail fetcher, then plain
HTTP, then Playwright. Every candidate text is judged by fetcher/jd_quality.assess;
junk is never returned as an active JD.
"""

import asyncio
import atexit
import html as html_lib
import json
import logging
import os
import re
import subprocess
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple, Union
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)



def page_user_agent() -> str:
    """The self-host crawler (CAREERAGENT_USER_AGENT) identifies itself on page fetches too, unless CRAWL_BROWSER_UA=1
    (see sources/user-agent.mjs); the hosted pipeline keeps the browser identity."""
    ua = os.getenv("CAREERAGENT_USER_AGENT")
    return ua if ua and os.getenv("CRAWL_BROWSER_UA") != "1" else BROWSER_USER_AGENT


_ROOT = Path(__file__).parent.parent
_SOURCES = _ROOT / "sources"

# The fingerprint rule lives in fetcher/fingerprint.py (stdlib only); re-exported
# here so existing imports keep working.
from fetcher.fingerprint import canonicalize_url, compute_job_fingerprint  # noqa: E402,F401
from fetcher.config import load as _load_config  # noqa: E402
from fetcher import host_tiers  # noqa: E402
from fetcher import ip_guard  # noqa: E402

# Timeouts / thresholds: config/jd_fetch.json (code defaults below), env vars win.
FETCH_CONFIG = _load_config("jd_fetch.json", {
    "detail_timeout_s": 45, "http_timeout_s": 15, "playwright_timeout_s": 40, "playwright_give_up": 10,
    "playwright_concurrency": 8, "http_failed_ttl_days": 7, "max_retry_after_s": 60, "default_retry_after_s": 5,
})
# Page chrome / markup patterns: config/jd_cleaning.json (no code copy: the file ships with the code).
_CLEANING = _load_config("jd_cleaning.json")


def _any_of(patterns, flags=0):
    """One regex for a list of alternatives; an empty list never matches (it must not match everywhere)."""
    return re.compile("|".join(patterns) or r"(?!)", flags)

from fetcher.jd_markdown import (  # noqa: E402,F401  (re-exported: tests and runner use jd_fetcher.html_fragment_to_text)
    _BLOCK_END_RE, _HEAD_START_RE, _ITEM_START_RE, _MEDIA_RE, _TAG_RE, _norm, html_fragment_to_text,
)

try:
    from fetcher.jd_quality import CAP, assess as _quality_assess, signals as _signals
except ImportError:  # quality module not present: accept any non-empty text
    CAP = 4000

    def _signals(text, stop=99):
        return 0

    def _quality_assess(text, title="", company=""):
        ok = bool(text and text.strip())
        return {"ok": ok, "reason": None if ok else "empty", "closed": False, "chars": len(text or "")}


def _assess(text: str, title: str = "", company: str = "") -> dict:
    q = _quality_assess(text, title=title or "", company=company or "")
    get = q.get if isinstance(q, dict) else (lambda k, d=None: getattr(q, k, d))
    return {"ok": bool(get("ok")), "closed": bool(get("closed", False)), "reason": get("reason")}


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


# ---------------------------------------------------------------------------
# Throttling: 429 / 503 is "come back later", not a failure to escalate.
# Same semantics as the Node layer (sources/providers/_http.mjs): Retry-After is
# honoured but CLAMPED, so a hostile or misconfigured `Retry-After: 86400`
# cannot stall a sweep.
# ---------------------------------------------------------------------------
THROTTLED_STATUSES = (429, 503)
MAX_RETRY_AFTER = float(FETCH_CONFIG["max_retry_after_s"])
DEFAULT_RETRY_AFTER = float(FETCH_CONFIG["default_retry_after_s"])


def parse_retry_after(value: Optional[str], default: float = DEFAULT_RETRY_AFTER) -> float:
    """Retry-After (delta-seconds or HTTP-date) -> seconds, clamped to [0, MAX_RETRY_AFTER]."""
    secs = default
    if value:
        try:
            secs = float(str(value).strip())
        except ValueError:
            try:
                secs = (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
            except Exception:
                secs = default
    return max(0.0, min(secs, MAX_RETRY_AFTER))


def failure_kind(status: Optional[str]) -> str:
    """'blocked:403' -> 'blocked', 'uncertain:timeout' -> 'uncertain', 'bad:nav_only' -> 'bad'."""
    return (status or "uncertain").split(":", 1)[0]


def throttled_status(seconds: float) -> str:
    return f"throttled:{seconds:g}"


def throttled_seconds(status: str) -> Optional[float]:
    """Back-off seconds carried by a 'throttled:<secs>' status, else None."""
    if not isinstance(status, str) or not status.startswith("throttled:"):
        return None
    return parse_retry_after(status.split(":", 1)[1])


def _is_bot_wall(text: str) -> bool:
    # Challenge pages are short; a long page that mentions "access denied" is a JD.
    t = (text or "").lower()
    return len(t) < 3000 and any(m in t for m in _BOT_MARKERS)


# ---------------------------------------------------------------------------
# HTML -> text
# ---------------------------------------------------------------------------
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


_ESCAPED_MARKUP_RE = re.compile(r"&lt;/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^&]{0,300})?/?&gt;")
_ENTITY_RE = re.compile(r"&(?:[a-zA-Z]{2,8}|#\d{2,6}|#x[0-9a-fA-F]{2,5});")
# Headings that start a list of OTHER postings under the JD (seen in final_seeder.db:
# ByteDance "相关职位" 7.8k rows, Accenture "Similar jobs" 7.8k, TCS "Similar jobs
# from search results" 3k, EY/NTT "Find similar jobs:"). Case-sensitive on purpose:
# a heading is capitalised, prose ("experience in similar jobs") is not.
_RELATED_JOBS_RE = _any_of(_CLEANING["related_jobs"])
_RELATED_JOBS_AFTER = float(_CLEANING.get("related_jobs_after", 0.4))


# Broken Word HTML that reached the text as words (TCS iBegin descriptions):
# `p listparagraphcxsplast="" style="text-indent:-18.0pt;mso-list:l3 level1 lfo4">`,
# `< span style="font-family:"Calibri",sans-serif;...">`, and stray `/p` tokens.
# A lowercase tag name followed by an attribute (`name="` or `name"=""`) up to its `>`.
_MARKUP_FRAGMENT_RE = _any_of(_CLEANING["markup_fragment"])

# Page chrome around the JD in stored page text (final_seeder.db, 161k passing rows):
# a site's search bar / saved-jobs nav / job-alert widget / skip link at the start,
# a footer, cookie-consent manager or "leaving this site" notice at the end.
# The blocks themselves are config/jd_cleaning.json: add a site's block there when the affix counts surface it.
_LEAD_CHROME = [re.compile(p, re.I) for p in _CLEANING["lead_chrome"]]
# Case-sensitive: these are headings and buttons, not prose.
_TAIL_CHROME_RE = _any_of(_CLEANING["tail_chrome"])
_TAIL_CHROME_AFTER = float(_CLEANING.get("tail_chrome_after", 0.25))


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
        m = _TAIL_CHROME_RE.search(cut, int(len(cut) * _TAIL_CHROME_AFTER))  # a consent manager can be half the page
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
    m = _RELATED_JOBS_RE.search(text, int(len(text) * _RELATED_JOBS_AFTER))
    if m:
        head = text[: m.start()].rstrip()
        if head and _assess(head, title, company)["ok"]:
            text = head
    return _strip_chrome(text, title, company)


def jsonld_postings(soup: BeautifulSoup) -> List[dict]:
    """Every schema.org JobPosting in the page's JSON-LD: all script tags, top-level lists and @graph arrays."""
    out = []
    for tag in soup.find_all("script", type=lambda t: t and t.strip().lower() == "application/ld+json"):
        try:
            data = json.loads(tag.string or tag.get_text() or "", strict=False)  # strict=False: raw newlines in strings
        except Exception:
            continue
        items = data if isinstance(data, list) else [data]
        items += [g for i in items if isinstance(i, dict) and isinstance(i.get("@graph"), list) for g in i["@graph"]]
        for item in items:
            if not isinstance(item, dict):
                continue
            types = item.get("@type")
            if any(str(t).endswith("JobPosting") for t in (types if isinstance(types, list) else [types])):
                out.append(item)
    return out


def _ld_text(posting: Optional[dict]) -> str:
    desc = (posting or {}).get("description")
    return html_fragment_to_text(desc) if isinstance(desc, str) else ""


def _jsonld_description(soup: BeautifulSoup) -> str:
    for item in jsonld_postings(soup):
        desc = item.get("description")
        if isinstance(desc, str) and len(desc.strip()) > 50:
            return html_fragment_to_text(desc)
    return ""


def parse_ld_date(value) -> Optional[datetime]:
    """schema.org date / datetime ('2026-08-29', '2026-09-23T09:59:26.060Z') -> aware UTC datetime, else None."""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def ld_expired(valid_through, now: Optional[datetime] = None) -> bool:
    """validThrough more than a day in the past (a bare date means the end of that day, any timezone)."""
    dt = parse_ld_date(valid_through)
    return bool(dt) and dt < (now or datetime.now(timezone.utc)) - timedelta(days=1)


def parse_html_jd(html: str, title: str = "", company: str = "") -> dict:
    """
    One job page -> {"text", "tier", "posting", "date_posted", "valid_through", "closed"}.
    JSON-LD first: a JobPosting description that passes the quality gate (after
    clean_jd_text) is the JD, tier "jsonld". Otherwise the page text extraction
    (extract_text_from_html), tier "http". closed = validThrough is in the past.
    """
    soup = BeautifulSoup(html or "", "html.parser")
    postings = jsonld_postings(soup)
    posting = next((p for p in postings if isinstance(p.get("description"), str) and p["description"].strip()),
                   postings[0] if postings else None)
    res = {"text": "", "tier": "http", "posting": posting, "closed": False,
           "date_posted": None, "valid_through": None}
    if posting:
        for key, field in (("date_posted", "datePosted"), ("valid_through", "validThrough")):
            v = posting.get(field)
            res[key] = v.strip()[:32] if isinstance(v, str) and v.strip() else None
        res["closed"] = ld_expired(res["valid_through"])
        ld = clean_jd_text(_ld_text(posting), title, company)
        if ld and _assess(ld, title, company)["ok"]:
            res.update(text=ld, tier="jsonld")
            return res
    res["text"] = _extract_from_soup(soup)
    return res


# Executable scripts, styles, inline SVG and comments: most of a job page's bytes and
# nothing the HTML parsers read. JSON data scripts (ld+json, Next.js __NEXT_DATA__) stay.
_SLIM_RE = re.compile(
    r"<script\b(?![^>]*\bapplication/(?:ld\+)?json)[^>]*>.*?</script\s*>"
    r"|<style\b[^>]*>.*?</style\s*>|<svg\b[^>]*>.*?</svg\s*>|<!--.*?-->", re.S | re.I)


def slim_html(html: str) -> str:
    """The page as stored in job_raw: 3-20x smaller once compressed (measured on live
    SmartRecruiters / Greenhouse / SuccessFactors / Phenom pages)."""
    # ponytail: drops inline JS state (Phenom's phApp.ddo); keep scripts if a parser ever reads them.
    return _SLIM_RE.sub("", html or "")


def text_from_raw(content_type: Optional[str], payload: Optional[str], title: str = "", company: str = "") -> str:
    """
    Re-derives the JD text from a stored raw payload (job_raw) the way the fetch
    path did: HTML -> parse_html_jd, JSON-LD -> its description, a detail /
    browser answer -> its "text", anything else is the text itself. Then clean_jd_text.
    """
    ct = (content_type or "").lower()
    s = payload or ""
    try:
        if "html" in ct:
            s = parse_html_jd(s, title, company)["text"]
        elif "ld+json" in ct:
            s = _ld_text(json.loads(s, strict=False))
        elif "json" in ct:
            s = (json.loads(s, strict=False) or {}).get("text") or ""
    except (ValueError, AttributeError):
        s = ""
    return clean_jd_text(s, title, company) or ""


def _container_text(soup: BeautifulSoup) -> str:
    for el in soup.select(_CHROME):
        el.decompose()
    for el in soup.find_all(_BLOCK_TAGS):  # `- ` / `### ` markers: fetcher/jd_markdown.py renders them
        el.insert_before("\n- " if el.name == "li" else "\n### " if el.name in _BLOCK_TAGS[4:10] else "\n")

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
    return _extract_from_soup(BeautifulSoup(html, "html.parser"))


def _extract_from_soup(soup: BeautifulSoup) -> str:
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
DETAIL_TIMEOUT = float(os.getenv("DETAIL_FETCH_TIMEOUT", FETCH_CONFIG["detail_timeout_s"]))
_detail_rules: Union[None, bool, List[dict]] = None  # None = not asked yet, False = no --list support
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


async def _get_detail_rules() -> Union[bool, List[dict]]:
    """`fetch-detail.mjs --list` -> [{"id", "hosts"}], asked once per process."""
    global _detail_rules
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
                          ats_provider: Optional[str] = None, info: Optional[dict] = None) -> Optional[dict]:
    """
    {"text", "closed", "via"[, "final"]} from a platform detail fetcher, or None when none
    applies or it fails. `info`, when given, receives the raw answer (see fetch_jd_two_tier).
    """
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
    if info is not None:
        info.update(tier="detail", content_type="application/json", payload=out)
        if isinstance(data.get("locations"), list):  # every location the posting names (Workday)
            info["locations"] = [str(x) for x in data["locations"] if x]
    return data


# ---------------------------------------------------------------------------
# Tier 2: plain HTTP
# ---------------------------------------------------------------------------
async def fetch_jd_http(url: str, timeout: float = float(FETCH_CONFIG["http_timeout_s"]), info: Optional[dict] = None) -> Tuple[Optional[str], str]:
    """
    (text, status): 'active' = got page text (not yet judged; a JSON-LD JobPosting
    description that passes the gate wins, see parse_html_jd), 'expired' = 404/410
    or a JSON-LD validThrough in the past,
    'blocked:<401|403|waf>' = auth / forbidden / bot wall, 'redirected' = bounced off
    the posting (see redirected_away), 'throttled:<secs>' = 429/503 with a clamped
    Retry-After, 'uncertain:<timeout|network|http_NNN|empty>' = anything else.
    Callers match the part before ':' (failure_kind).
    """
    headers = {
        "User-Agent": page_user_agent(),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        # Self-host: every hop (redirects included) is refused when it resolves to a private/metadata address.
        async with ip_guard.client(headers=headers, follow_redirects=True, timeout=timeout) as client:
            resp = await client.get(url)
            if resp.status_code == 405:
                # iCIMS tenants answer 405 to a browser-like User-Agent (and 200 to a plain client):
                # retry once with the library's default User-Agent.
                resp = await client.get(url, headers={"User-Agent": f"python-httpx/{httpx.__version__}", "Accept": "*/*"})
            if resp.status_code == 503 and (urlparse(url).hostname or "").endswith(".icims.com"):
                # iCIMS 503s transiently under load: one short pause, one retry.
                await asyncio.sleep(1.5)
                resp = await client.get(url)
    except ip_guard.BlockedAddress as e:
        logger.warning(f"Not fetched (non-public address): {url}: {e}")
        return None, "bad:private_address"
    except httpx.TimeoutException as e:
        logger.warning(f"Fast HTTP fetch timed out for {url}: {e!r}")
        return None, "uncertain:timeout"
    except Exception as e:
        logger.warning(f"Fast HTTP fetch failed for {url}: {e}")
        return None, "uncertain:network"
    if resp.status_code in (404, 410):
        return None, "expired"
    if resp.status_code in (401, 403):
        return None, f"blocked:{resp.status_code}"
    body = resp.text or ""
    if _is_bot_wall(_norm(_TAG_RE.sub(" ", _MEDIA_RE.sub(" ", body[:20000])))):
        return None, "blocked:waf"
    if resp.status_code in THROTTLED_STATUSES:
        # Retried after the domain schedule has been pushed back, never escalated
        # to a browser render: that would hit the same host 10-40 times more.
        secs = parse_retry_after(resp.headers.get("Retry-After"))
        logger.warning(f"HTTP {resp.status_code} (throttled {secs:g}s) for {url}")
        return None, throttled_status(secs)
    if resp.status_code != 200:  # incl. 202 Accepted (IBM's empty challenge reply): never read as a description
        logger.warning(f"HTTP {resp.status_code} for {url}")
        return None, f"uncertain:http_{resp.status_code}"
    if resp.history and redirected_away(url, str(resp.url)):
        return None, "redirected"
    page = parse_html_jd(body)
    if info is not None:
        info.update(tier=page["tier"], date_posted=page["date_posted"], valid_through=page["valid_through"])
        if page["tier"] == "jsonld":  # the JSON-LD source is all a re-parse needs, at ~1/20 the size
            info.update(content_type="application/ld+json", payload=json.dumps(page["posting"], ensure_ascii=False))
        else:
            info.update(content_type="text/html", payload=slim_html(body))
    if page["closed"]:
        logger.info(f"JSON-LD validThrough {page['valid_through']} has passed: {url}")
        return None, "expired"
    text = page["text"]
    return (text, "active") if text else (None, "uncertain:empty")


# ---------------------------------------------------------------------------
# Tier 3: Playwright (persistent browser service; cold-start CLI as fallback)
# ---------------------------------------------------------------------------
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

        script_path = _SOURCES / "browser-service.mjs"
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


def _browser_result(data: dict, url: str = "") -> Tuple[Optional[str], str]:
    """Browser JSON ({text, title, statusCode, finalUrl, error}) -> (text, status), same contract as fetch_jd_http."""
    err = str(data.get("error") or "")
    if err:
        logger.warning(f"Browser error for {data.get('url')}: {err}")
    code = data.get("statusCode") or 200
    text = (data.get("text") or "").strip()
    if code in (404, 410):
        return None, "expired"
    if code in (401, 403):
        return None, f"blocked:{code}"
    if _is_bot_wall(f"{data.get('title') or ''}\n{text}"):
        return None, "blocked:waf"
    if code in THROTTLED_STATUSES or code == 202:  # no response headers from the browser tier; 202 = "try later", its body is never a JD
        return None, throttled_status(parse_retry_after(None))
    if url and redirected_away(url, data.get("finalUrl") or ""):
        return None, "redirected"
    if text:
        return text, "active"
    if "timeout" in err.lower():
        return None, "uncertain:timeout"
    return None, "uncertain:browser" if err else "uncertain:empty"


async def fetch_jd_playwright(url: str, timeout: float = float(FETCH_CONFIG["playwright_timeout_s"]), info: Optional[dict] = None) -> Tuple[Optional[str], str]:
    """Renders the page in the persistent browser service; same (text, status) contract as fetch_jd_http."""
    try:
        if not await is_browser_service_healthy():
            await ensure_browser_service()

        async with httpx.AsyncClient(timeout=timeout + 25.0) as client:  # goto + render wait
            resp = await client.post(
                f"{BROWSER_SERVICE_URL}/fetch",
                json={"url": url, "timeout": int(timeout * 1000)},
            )
        if resp.status_code == 200:
            if info is not None:
                info.update(tier="browser", content_type="application/json", payload=resp.text)
            return _browser_result(resp.json(), url)
    except Exception as e:
        logger.warning(f"Browser service request failed for {url}: {e}")
        # Only fall back to the cold-start CLI if the daemon socket itself failed to connect
        if isinstance(e, (httpx.ConnectError, httpx.ConnectTimeout)):
            logger.info(f"Browser daemon unavailable; falling back to sync process for {url}...")
            return await asyncio.to_thread(fetch_jd_playwright_sync, url, int(timeout))
        if isinstance(e, httpx.TimeoutException):
            return None, "uncertain:timeout"

    return None, "uncertain:browser"

def fetch_jd_playwright_sync(url: str, timeout: int = 25) -> Tuple[Optional[str], str]:
    """Cold-start fallback: runs `node sources/fetch-playwright.mjs <url>`."""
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
        return None, "uncertain:timeout"
    except Exception as e:
        logger.error(f"Playwright fallback error for {url}: {e}")
        return None, "uncertain"

_playwright_semaphore: Optional[asyncio.Semaphore] = None

def get_playwright_semaphore() -> asyncio.Semaphore:
    """Bounds concurrent Playwright tabs (PLAYWRIGHT_CONCURRENCY, default 8)."""
    global _playwright_semaphore
    if _playwright_semaphore is None:
        _playwright_semaphore = asyncio.Semaphore(int(os.getenv("PLAYWRIGHT_CONCURRENCY", FETCH_CONFIG["playwright_concurrency"])))
    return _playwright_semaphore


# ---------------------------------------------------------------------------
# "HTTP gives no usable JD here, go straight to Playwright" rules (.data/scraping_rules.json).
# Keyed per company; a domain key is used only when no company is known and the host
# is not a shared ATS host. Entries expire after RULE_TTL.
# ---------------------------------------------------------------------------
_RULES_FILE = _ROOT / ".data" / "scraping_rules.json"
RULE_TTL = float(FETCH_CONFIG["http_failed_ttl_days"]) * 24 * 3600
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
# Per-domain Playwright give-up (in-process, i.e. per run). A host whose renders
# never produce a passing JD (timeouts, placeholders, apply forms) stops being
# rendered after PLAYWRIGHT_GIVE_UP tries: the logs held 31k page.goto timeouts
# at 40 s each, 17.7k of them on one host.
# ---------------------------------------------------------------------------
PLAYWRIGHT_GIVE_UP = int(os.getenv("PLAYWRIGHT_GIVE_UP", FETCH_CONFIG["playwright_give_up"]))
_pw_tally: Dict[str, List[int]] = {}  # domain -> [renders, renders that passed]


def playwright_given_up(domain: str) -> bool:
    tries, wins = _pw_tally.get(domain, (0, 0))
    return PLAYWRIGHT_GIVE_UP > 0 and wins == 0 and tries >= PLAYWRIGHT_GIVE_UP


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
    info: Optional[dict] = None,
) -> Tuple[Optional[str], str]:
    """
    Detail fetcher -> HTTP (JSON-LD first) -> Playwright. Returns (text, "active") only
    for text that passes jd_quality.assess (after clean_jd_text); otherwise (None,
    "expired" | "blocked:<why>" | "bad:<reason>" | "throttled:<secs>" | "uncertain:<why>").
    A redirect off the posting (redirected_away) counts as "expired".
    Playwright runs only when HTTP gave no passing text and the domain has not
    exhausted PLAYWRIGHT_GIVE_UP renders without a single pass; the longest
    passing text wins.

    `info`, when given, is filled with the raw payload behind the result: tier
    (detail / jsonld / http / browser), content_type, payload (str), the
    JSON-LD date_posted / valid_through when the HTTP tier saw them, and the
    detail module's `locations` list when it returned one. For a
    failure it holds the last tier that returned a payload.
    """
    if allow_playwright and url and host_tiers.dead(urlparse(url).netloc):  # learned in earlier runs: nothing works for this host from here
        return (None, "uncertain:host_dead")
    passing: List[Tuple[str, dict]] = []
    outcome = "uncertain"  # last informative failure; a later network error does not hide it
    seen: List[dict] = []  # each tier's info, in call order

    def judge(text: Optional[str], status: str, t_info: dict) -> bool:
        """Records one tier's result; True means the posting is closed."""
        nonlocal outcome
        seen.append(t_info)
        if status == "expired":
            return True
        if status.startswith("blocked"):
            outcome = status
        elif status.startswith("uncertain:") and outcome == "uncertain":
            outcome = status  # keep the reason while nothing more informative is known
        if status == "redirected":
            # A posting that bounces to the board's own listing is gone. It used
            # to be recorded as a retryable failure, so every dead posting burned
            # all MAX_FETCH_ATTEMPTS (~11k wasted fetches: EPAM, Accenture, Wells
            # Fargo). redirected_away() already ignores scheme/host/locale-only
            # redirects, so what reaches here really has lost the posting id.
            return True
        if not text:
            return False
        text = clean_jd_text(text, title, company or "")
        q = _assess(text, title, company or "")
        if q["closed"]:
            return True
        if q["ok"]:
            passing.append((text, t_info))
        else:
            outcome = f"bad:{q['reason'] or 'unknown'}"
        return False

    def done(text: Optional[str], status: str, src: Optional[dict] = None) -> Tuple[Optional[str], str]:
        if info is not None:
            dates = {k: d[k] for d in seen for k in ("date_posted", "valid_through", "locations") if d.get(k)}
            src = src if src is not None else next((d for d in reversed(seen) if d.get("payload")), {})
            info.update(src, **dates)
        return text, status

    d_info: dict = {}
    detail = await fetch_jd_detail(url, company, title, ats_provider, info=d_info)
    if detail:
        if detail.get("closed") or judge(detail.get("text"), "active", d_info):
            return done(None, "expired")
        if passing:
            return done(passing[0][0], "active", passing[0][1])
        if detail.get("final"):
            # The detailer read the platform's own record for the posting (what its
            # page renders): no JD there means none on the page, and rendering it only
            # cost a 40 s timeout (Kotak's title-only Oracle requisitions: 2k of them).
            return done(None, outcome if outcome.startswith("bad:") else "bad:source_empty")

    domain = urlparse(url).netloc.lower() if url else ""
    skip_http = allow_playwright and (force_playwright or is_http_failed(company, domain))
    if not skip_http:
        h_info: dict = {}
        text, status = await fetch_jd_http(url, info=h_info)
        if judge(text, status, h_info):
            return done(None, "expired")
        if status.startswith("throttled:"):  # the host asked for quiet; don't render it
            return done(None, status)
        if passing:
            return done(passing[0][0], "active", passing[0][1])

    if allow_playwright and playwright_given_up(domain):
        logger.info(f"[Fetcher] Playwright skipped for {url}: {PLAYWRIGHT_GIVE_UP} renders on {domain} gave no usable JD")
        if outcome == "uncertain":
            outcome = "uncertain:pw_given_up"
    elif allow_playwright:
        logger.info(f"[Fetcher] Playwright for {url} (HTTP: {'skipped' if skip_http else outcome})")
        p_info: dict = {"tier": "browser"}
        async with get_playwright_semaphore():
            text, status = await fetch_jd_playwright(url, info=p_info)
        before = len(passing)
        closed = judge(text, status, p_info)
        tally = _pw_tally.setdefault(domain, [0, 0])
        tally[0] += 1
        tally[1] += int(closed or len(passing) > before)  # a closure is a real answer too
        if closed:
            return done(None, "expired")
        if status.startswith("throttled:") and not passing:
            return done(None, status)
        if passing and not skip_http:
            mark_http_failed(company, domain)
            logger.info(f"[Fetcher] HTTP gave no usable JD but Playwright did; routing '{company or domain}' to Playwright.")

    if passing:
        text, src = max(passing, key=lambda t: len(t[0]))
        return done(text, "active", src)
    return done(None, outcome)
