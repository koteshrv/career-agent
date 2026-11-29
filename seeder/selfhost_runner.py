#!/usr/bin/env python3
"""
selfhost_runner.py - the crawler of a self-hosted CareerAgent (`CRAWLER_MODE=selfhost`, Dockerfile target `selfhost`).

Runs on the user's own machine and IP. No AI call, no VPN, no browser, no login, no CAPTCHA: public board endpoints
only, through the same provider layer as the hosted pipeline (sources/bridge.mjs, fetcher/, extractor/rules_extract.py,
database/pg.py). The API owns every table; this process only waits for it (selfhost_state.schema_ready = true).

Loop:
  1. selfhost_catalog <- bundled providers.json + providers-enumerated.json, then CATALOG_URL (every 24 h; empty = off).
     Preset ids (config/presets.json) go into extra->'presets'.
  2. Every 10 s: claim a selfhost_crawl_requests row (FOR UPDATE SKIP LOCKED), else start a scheduled run when
     selfhost_state.schedule.every_hours (default 12; 0 = manual only) has passed since the last run.
  3. Crawl the boards (the request's board_ids, else every selected board): CRAWL_CONCURRENCY boards at once, a
     per-domain rate limiter, rules-only metadata, upserts into jobs, and expiry of the jobs a board that answered no
     longer lists. One selfhost_crawl_runs row per run, updated after every board (the setup wizard shows progress).

Env: DATABASE_URL (required), CRAWL_CONCURRENCY (3), CRAWL_DOMAIN_DELAY (1.0 s), CRAWL_MAX_FETCH (300 description pages
per board per run), CRAWL_BOARD_TIMEOUT (600 s), CATALOG_URL, SELFHOST_BROWSER=1 (only in an image that has Chromium), CRAWL_BROWSER_UA=1 (send a browser User-Agent where
an adapter or JD rule asks for one; off by default, the user's own responsibility).
"""
import asyncio
import json
import logging
import os
import re
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import hashlib

import httpx

import runner  # noqa: F401  (reused: DomainRateLimiter, load_all_providers; its import sets up file logging, undone below)
from database import pg
from database.geo import infer_country
from database.groups import assign_groups
from database.job_flags import job_flags
from extractor import rules_extract
from fetcher import ip_guard
from fetcher.jd_fetcher import clean_jd_text, compute_job_fingerprint, fetch_jd_two_tier, html_fragment_to_text
from fetcher.jd_quality import CAP, assess
from scripts.freshness import EMPLOYER_PROVIDERS, epoch_iso, to_row

VERSION = "0.1.0"
USER_AGENT = f"CareerAgent-selfhost/{VERSION} (+https://github.com/koteshrv/career-agent)"
REPO = Path(__file__).resolve().parent
DEFAULT_CATALOG_URL = "https://raw.githubusercontent.com/koteshrv/career-agent/main/seeder/providers.json"
CATALOG_EVERY_S = 24 * 3600
CATALOG_MAX_BYTES = 30 * 1024 * 1024
POLL_S = 10
# Providers whose listing only works inside a real Chromium page (besides entries with "transport": "browser").
BROWSER_PROVIDERS = {"ncs", "nmdc", "rbi", "powergrid", "successfactors-classic"}
BLOCKED_NOTE = "blocked: site rejects non-browser clients"
_BLOCKED = re.compile(r"\bHTTP 40[13]\b|cloudflare|captcha|access denied|forbidden", re.I)
NEEDS_BROWSER_NOTE = "needs_browser: this board lists its jobs only in a real browser, which the self-host image does not include; skipped"

log = logging.getLogger("selfhost")


def identifying() -> bool:
    """Every request says CareerAgent-selfhost (sources/user-agent.mjs FORCED_USER_AGENT) unless CRAWL_BROWSER_UA=1."""
    return bool(os.environ.get("CAREERAGENT_USER_AGENT")) and os.environ.get("CRAWL_BROWSER_UA") != "1"


def _env(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


# ---- catalog ---------------------------------------------------------------------------------------------------

def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:80]


def load_presets(path: Path = REPO / "config" / "presets.json") -> List[Dict]:
    return json.loads(path.read_text(encoding="utf-8"))["presets"]


def presets_for(e: Dict, presets: List[Dict]) -> List[str]:
    return [p["id"] for p in presets
            if e.get("domain") in p.get("domains", ()) or e.get("provider") in p.get("providers", ())
            or e["company"] in p.get("companies", ())]


def needs_browser(e: Dict) -> bool:
    return e.get("transport") == "browser" or e.get("provider") in BROWSER_PROVIDERS


def sanitize(e) -> Optional[Dict]:
    """A catalog entry the bridge may run, or None. A remote catalog is untrusted input: `local-parser` runs a configured
    command and is never accepted, and no entry keeps a `parser` block (local-parser's detect() would claim it)."""
    if not isinstance(e, dict):
        return None
    company = e.get("company") or e.get("name")
    provider = e.get("provider")
    if not isinstance(company, str) or not company.strip() or len(company) > 200:
        return None
    if provider is not None and (not isinstance(provider, str) or provider == "local-parser"):
        return None
    e = {k: v for k, v in e.items() if k != "parser"}
    e["company"] = company.strip()
    return e


def country_of(e: Dict) -> Optional[str]:
    cc = e.get("country_code")
    if isinstance(cc, str) and len(cc) == 2:
        return cc.upper()
    return infer_country(e["country"])[0] if isinstance(e.get("country"), str) else None


def catalog_rows(entries, source: str, presets: List[Dict]) -> List[Dict]:
    rows, taken = [], set()
    for raw in entries:
        e = sanitize(raw)
        if not e:
            continue
        # ponytail: the id is the company slug, first entry wins (a clash gets -<provider>); a renamed company becomes a new board.
        base = slug(e["company"]) or "board"
        cid = base if base not in taken else f"{base}-{slug(e.get('provider') or 'auto')}"
        n = 2
        while cid in taken:
            cid, n = f"{base}-{n}", n + 1
        taken.add(cid)
        extra = {"entry": e, "tier": e.get("tier") or "curated", "presets": presets_for(e, presets),
                 "needs_browser": needs_browser(e)}
        rows.append({
            "id": cid, "company": e["company"], "provider": e.get("provider") or "auto", "domain": e.get("domain"),
            "country": country_of(e), "url": e.get("careers_url") or e.get("url") or e.get("api") or "",
            "api": e.get("api") or e.get("api_url"), "extra": json.dumps(extra, ensure_ascii=False), "source": source,
        })
    return rows


# Bundled rows never overwrite a remote (newer) one; neither touches rows the API added (source 'custom').
_UPSERT_CATALOG = """
INSERT INTO selfhost_catalog (id, company, provider, domain, country, url, api, extra, source, updated_at)
VALUES (%(id)s, %(company)s, %(provider)s, %(domain)s, %(country)s, %(url)s, %(api)s, %(extra)s::jsonb, %(source)s, now())
ON CONFLICT (id) DO UPDATE SET company = EXCLUDED.company, provider = EXCLUDED.provider, domain = EXCLUDED.domain,
    country = EXCLUDED.country, url = EXCLUDED.url, api = EXCLUDED.api, extra = EXCLUDED.extra, source = EXCLUDED.source,
    updated_at = now()
WHERE (selfhost_catalog.source = 'bundled' OR (selfhost_catalog.source = 'remote' AND EXCLUDED.source = 'remote'))
  AND (selfhost_catalog.company, selfhost_catalog.provider, selfhost_catalog.domain, selfhost_catalog.country,
       selfhost_catalog.url, selfhost_catalog.api, selfhost_catalog.extra, selfhost_catalog.source)
      IS DISTINCT FROM
      (EXCLUDED.company, EXCLUDED.provider, EXCLUDED.domain, EXCLUDED.country, EXCLUDED.url, EXCLUDED.api,
       EXCLUDED.extra, EXCLUDED.source)
"""


# Entry keys a remote catalog may still change on a board the user selected: labels and counts, never where it is read from.
COSMETIC_KEYS = {"domain", "notes", "sector", "jobs_seen", "jobs_found", "india_jobs", "tier", "source", "name_guessed_from_slug",
                 "country", "country_code"}
_SKIPPED = """UPDATE selfhost_catalog SET extra = extra || jsonb_build_object('remote_change_skipped', %s::jsonb)
WHERE id = %s AND source <> 'custom'"""


def _where(e: Dict) -> Dict:
    return {k: v for k, v in (e or {}).items() if k not in COSMETIC_KEYS}


def hold_selected(conn, rows: List[Dict]) -> List[Dict]:
    """Remote rows minus those that would re-point a SELECTED board (provider, URL, API, board slug, tenant: anything but
    COSMETIC_KEYS). A held change is logged and kept in the stored row's extra.remote_change_skipped for the user to see;
    the board keeps crawling what they chose. A compromised catalog therefore cannot move a selected board elsewhere."""
    ids = [r["id"] for r in rows]
    with conn.cursor() as cur:
        cur.execute("SELECT c.id, c.provider, c.url, c.api, c.extra->'entry' FROM selfhost_catalog c"
                    " JOIN selfhost_boards b ON b.catalog_id = c.id WHERE b.selected AND c.id = ANY(%s)", (ids,))
        stored = {r[0]: r[1:] for r in cur.fetchall()}
    out = []
    for r in rows:
        old = stored.get(r["id"])
        new_entry = json.loads(r["extra"])["entry"]
        if old is None or (old[0], old[1], old[2], _where(old[3])) == (r["provider"], r["url"], r["api"], _where(new_entry)):
            out.append(r)
            continue
        log.warning(f"Catalog: kept your selected board {r['id']} ({r['company']}) as it is; the downloaded catalog would "
                    f"re-point it ({old[1] or old[2]} -> {r['url'] or r['api']}). To take it: unselect the board; the next catalog "
                    f"refresh (daily, or a crawler restart) applies it; then select it again.")
        with conn.cursor() as cur:
            cur.execute(_SKIPPED, (json.dumps({"provider": r["provider"], "url": r["url"], "api": r["api"],
                                               "entry": new_entry}, ensure_ascii=False), r["id"]))
    return out


def write_catalog(conn, rows: List[Dict]) -> int:
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(_UPSERT_CATALOG, rows)
    return len(rows)


_PRESETS_STATE = """INSERT INTO selfhost_state (key, value) VALUES ('presets', %s::jsonb)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"""


def write_presets(conn, presets: List[Dict]) -> List[Dict]:
    """selfhost_state.presets = [{id, label, description, board_count}] over the whole stored catalog (what the API lists)."""
    with conn.cursor() as cur:
        cur.execute("SELECT p, count(*) FROM selfhost_catalog, jsonb_array_elements_text(extra->'presets') p GROUP BY p")
        counts = dict(cur.fetchall())
        out = [{"id": p["id"], "label": p["label"], "description": p.get("description") or "", "board_count": counts.get(p["id"], 0)}
               for p in presets]
        cur.execute(_PRESETS_STATE, (json.dumps(out, ensure_ascii=False),))
    return out


async def _download(url: str, timeout: float) -> bytes:
    body = bytearray()
    async with ip_guard.guarded_client(timeout=timeout, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as c:
        async with c.stream("GET", url) as r:
            r.raise_for_status()
            async for chunk in r.aiter_bytes():
                body += chunk
                if len(body) > CATALOG_MAX_BYTES:
                    raise ValueError(f"catalog larger than {CATALOG_MAX_BYTES} bytes")
    return bytes(body)


def fetch_catalog(url: str, timeout: float = 30.0) -> List[Dict]:
    """The remote providers.json; raises on anything but a JSON list of entries, on a non-public address (any redirect
    hop), and when CATALOG_SHA256 is set and the download does not match it."""
    body = asyncio.run(_download(url, timeout))
    want = os.environ.get("CATALOG_SHA256", "").strip().lower()
    if want and hashlib.sha256(body).hexdigest() != want:
        raise ValueError("catalog does not match CATALOG_SHA256")
    data = json.loads(body)
    if not isinstance(data, list) or not data:
        raise ValueError("catalog is not a non-empty JSON list")
    return data


def refresh_catalog(conn, presets: List[Dict], bundled: bool = True) -> Dict[str, int]:
    """Bundled first, then CATALOG_URL. Offline or a bad download only logs: the bundled catalog stands."""
    out = {}
    if bundled:
        out["bundled"] = write_catalog(conn, catalog_rows(runner.load_all_providers(str(REPO / "providers.json")), "bundled", presets))
    url = os.environ.get("CATALOG_URL", DEFAULT_CATALOG_URL).strip()
    if url:
        try:
            out["remote"] = write_catalog(conn, hold_selected(conn, catalog_rows(fetch_catalog(url), "remote", presets)))
        except Exception as e:
            log.warning(f"Catalog refresh from {url} failed ({type(e).__name__}: {e}); keeping the catalog already stored")
    write_presets(conn, presets)
    log.info(f"Catalog refreshed: {out}")
    return out


# ---- state, requests, runs -------------------------------------------------------------------------------------

def state(conn, key: str):
    with conn.cursor() as cur:
        cur.execute("SELECT value FROM selfhost_state WHERE key = %s", (key,))
        r = cur.fetchone()
    return r[0] if r else None


def schema_ready(conn) -> bool:
    import psycopg
    try:
        return state(conn, "schema_ready") is True
    except psycopg.errors.UndefinedTable:
        return False


_CLAIM = """UPDATE selfhost_crawl_requests SET claimed_at = now() WHERE id = (
    SELECT id FROM selfhost_crawl_requests WHERE claimed_at IS NULL ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING id, board_ids"""


def claim_request(conn) -> Optional[Tuple[str, Optional[List[str]]]]:
    """(request id, board_ids or None) of the oldest unclaimed request, claimed in one statement; None when the queue is empty."""
    with conn.cursor() as cur:
        cur.execute(_CLAIM)
        r = cur.fetchone()
    return (str(r[0]), r[1]) if r else None


def every_hours(conn) -> float:
    v = state(conn, "schedule")
    v = v.get("every_hours") if isinstance(v, dict) else v
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else 12.0


def schedule_due(conn) -> bool:
    hours = every_hours(conn)
    if hours <= 0:
        return False
    with conn.cursor() as cur:
        cur.execute("SELECT EXISTS (SELECT 1 FROM selfhost_boards WHERE selected),"
                    " COALESCE(max(started_at) < now() - %s * interval '1 hour', true) FROM selfhost_crawl_runs", (hours,))
        any_selected, due = cur.fetchone()
    return bool(any_selected and due)


def boards_for(conn, board_ids: Optional[List[str]]) -> List[Dict]:
    """The request's boards, or every selected one. A row without extra.entry (one the API added) is crawled from its columns."""
    with conn.cursor() as cur:
        if board_ids:
            cur.execute("SELECT id, company, provider, url, api, extra FROM selfhost_catalog WHERE id = ANY(%s) ORDER BY id", (list(board_ids),))
        else:
            cur.execute("SELECT c.id, c.company, c.provider, c.url, c.api, c.extra FROM selfhost_catalog c"
                        " JOIN selfhost_boards b ON b.catalog_id = c.id WHERE b.selected ORDER BY c.id")
        rows = cur.fetchall()
    out = []
    for cid, company, provider, url, api, extra in rows:
        extra = extra or {}
        entry = sanitize(extra.get("entry") or {"company": company, "careers_url": url, "api": api,
                                                 **({"provider": provider} if provider and provider != "auto" else {})})
        if entry:
            out.append({"id": cid, "company": company, "entry": entry, "needs_browser": bool(extra.get("needs_browser"))})
    return out


_RUN_START = """INSERT INTO selfhost_crawl_runs (id, started_at, boards, jobs_seen, jobs_new, jobs_expired, errors)
VALUES (gen_random_uuid(), now(), %s, 0, 0, 0, '[]'::jsonb) RETURNING id"""
_RUN_PROGRESS = "UPDATE selfhost_crawl_runs SET jobs_seen = %s, jobs_new = %s, jobs_expired = %s, errors = %s::jsonb WHERE id = %s"
_RUN_FINISH = "UPDATE selfhost_crawl_runs SET finished_at = now() WHERE id = %s"
_RUN_STALE = """UPDATE selfhost_crawl_runs SET finished_at = now(),
    errors = errors || '[{"error": "the crawler stopped before this run finished"}]'::jsonb WHERE finished_at IS NULL"""


def close_stale_runs(conn) -> int:
    with conn.cursor() as cur:
        cur.execute(_RUN_STALE)
        n = cur.rowcount
        cur.execute("DELETE FROM selfhost_state WHERE key = %s", (PROGRESS_KEY,))  # a stopped crawler's progress
        return n


# ---- live progress (selfhost_state.crawl_progress) -------------------------------------------------------------

PROGRESS_KEY = "crawl_progress"
HEARTBEAT_S = 2.0
MAX_EVENTS = 10
# The run's phase is the slowest thing a board in flight is doing (several boards run at once).
_PHASE_ORDER = ["fetching_descriptions", "fetching_listings", "expiring", "saving"]
_STATE_UPSERT = """INSERT INTO selfhost_state (key, value) VALUES (%s, %s::jsonb)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"""
# Listing errors worth one more try (not a timeout: that already took CRAWL_BOARD_TIMEOUT).
_TRANSIENT = re.compile(r"HTTP (?:429|5\d\d)\b|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|fetch failed|socket hang up|other side closed", re.I)


def _iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class Progress:
    """What the run is doing right now, for the web's live block (API: GET /v1/selfhost/status crawler.progress).
    Written at every board boundary and by a heartbeat at most every HEARTBEAT_S, deleted when the run ends; an
    updated_at older than 60 s with no running run reads as not running. Progress(None) writes nothing (tests)."""

    def __init__(self, conn, run_id=None, total: Optional[int] = None, phase: str = "fetching_listings"):
        self.conn = conn
        self.d = {"run_id": str(run_id) if run_id else None, "phase": phase, "started_at": _iso(), "updated_at": _iso(),
                  "boards_total": total, "boards_done": 0, "jobs_seen": 0, "jobs_new": 0, "jobs_expired": 0, "errors": 0,
                  "events": []}
        self.current: Dict[str, Dict] = {}

    def board(self, b: Dict, phase: str, **kw) -> None:
        cur = self.current.setdefault(b["id"], {"board": b["id"], "company": b["company"],
                                                "provider": b["entry"].get("provider") or "auto", "since": _iso()})
        cur.update(phase=phase, **kw)
        self.d["phase"] = phase

    def event(self, text: str) -> None:
        self.d["events"] = (self.d["events"] + [{"at": _iso(), "text": text[:200]}])[-MAX_EVENTS:]

    def finish_board(self, b: Dict, r: Dict) -> None:
        self.current.pop(b["id"], None)
        d = self.d
        d["boards_done"] += 1
        d["jobs_seen"] += r["seen"]
        d["jobs_new"] += r["new"]
        d["jobs_expired"] += r["expired"]
        d["errors"] += bool(r["error"])
        self.write()

    def snapshot(self) -> Dict:
        cur = list(self.current.values())
        phase = min((c["phase"] for c in cur), key=_PHASE_ORDER.index, default=self.d["phase"])
        return {**self.d, "phase": phase, "updated_at": _iso(), "current": cur,
                # jobs of the boards in flight count as seen as soon as their listing is in
                "jobs_seen": self.d["jobs_seen"] + sum(c.get("jobs") or 0 for c in cur)}

    def write(self) -> None:
        if self.conn is None:
            return
        with self.conn.cursor() as cur:
            cur.execute(_STATE_UPSERT, (PROGRESS_KEY, json.dumps(self.snapshot(), ensure_ascii=False)))

    def clear(self) -> None:
        if self.conn is not None:
            with self.conn.cursor() as cur:
                cur.execute("DELETE FROM selfhost_state WHERE key = %s", (PROGRESS_KEY,))

    async def heartbeat(self) -> None:
        while True:
            await asyncio.sleep(HEARTBEAT_S)
            self.write()


# ---- one board -------------------------------------------------------------------------------------------------

async def list_board(entry: Dict, timeout: float) -> Tuple[Optional[Dict], Optional[str]]:
    """(bridge.mjs output, None) or (None, why it failed). A failed board is never an empty one."""
    proc = await asyncio.create_subprocess_exec(
        "node", str(REPO / "sources" / "bridge.mjs"), json.dumps(entry), cwd=str(REPO),
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return None, f"listing timed out after {timeout:g}s"
    try:
        data = json.loads(out.decode("utf-8", errors="replace") or "{}")
    except ValueError:
        data = {}
    if proc.returncode != 0 or not isinstance(data, dict) or data.get("error") or not isinstance(data.get("jobs"), list):
        tail = err.decode("utf-8", errors="replace").strip().splitlines()[-1:]
        return None, str((data.get("error") if isinstance(data, dict) else None) or (tail[0] if tail else "listing failed"))[:300]
    return data, None


def listing_rows(board: Dict, data: Dict) -> List[Dict]:
    """The bridge's jobs as result rows (scripts/freshness.py shape): listing text judged by jd_quality, employer of a
    portfolio board as the company."""
    entry, rows, seen = board["entry"], [], set()
    provider = entry.get("provider") or data.get("provider")
    for j in data["jobs"]:
        url, title = j.get("url"), j.get("title")
        if not (isinstance(url, str) and url.startswith(("https://", "http://")) and isinstance(title, str) and title.strip()):
            continue
        fp = compute_job_fingerprint(url)
        if fp in seen:
            continue
        seen.add(fp)
        employer = str(j.get("employer") or "").strip() if provider in EMPLOYER_PROVIDERS else ""
        card = html_fragment_to_text(j["description"]) if isinstance(j.get("description"), str) and j["description"] else ""
        text = clean_jd_text(card, title, entry["company"]) or ""
        q = assess(text, title, entry["company"])
        rows.append({
            "fingerprint": fp, "company": employer or entry["company"], "title": title.strip(), "url": url,
            "location": j.get("location") if isinstance(j.get("location"), str) else None, "provider": provider,
            "text": text if q["ok"] else "", "quality": "ok" if q["ok"] else (q.get("reason") or "bad"),
            "cut": CAP - 10 <= len(card) <= CAP, "listing": j,
            "date_posted": j.get("date_posted") or epoch_iso(j.get("postedAt")),
            **({"company_raw": entry["company"]} if employer and employer != entry["company"] else {}),
        })
    return rows


async def fill_descriptions(rows: List[Dict], limiter, max_fetch: int, on_page=None) -> int:
    """Description pages for rows whose listing had no usable (or a cut) text: platform detail module, then plain HTTP
    (no browser). A posting the page says is closed gets r["closed"]. Returns how many pages refused us (blocked).
    on_page(done, total) is called before each page."""
    blocked = 0
    todo = [r for r in rows if not r["text"] or r["cut"]][:max_fetch]
    for i, r in enumerate(todo):
        if on_page:
            on_page(i, len(todo))
        url = r["url"]
        if limiter.tripped(url):
            continue
        async with limiter.get_domain_semaphore(limiter.get_domain(url)):
            await limiter.wait(url)
            info: Dict = {}
            text, status = await fetch_jd_two_tier(url, allow_playwright=False, company=r["company"], title=r["title"],
                                                   ats_provider=r["provider"], info=info)
        limiter.record_result(url, status)
        blocked += status.startswith("blocked")
        if status == "expired":
            r["closed"] = True
        elif status == "active" and text:
            r.update(text=text, quality="ok", cut=False, date_posted=r["date_posted"] or info.get("date_posted"))
    return blocked


def job_rows(board_id: str, rows: List[Dict]) -> List[Dict]:
    """Rows for pg.upsert_jobs: groups, flags, rules-only metadata (scripts/freshness.to_row), tagged with the board.
    With no AI, the rules' workplace stands in for the model's remote_policy (else every job without a location label
    or hybrid wording would be stored onsite)."""
    assign_groups(rows)
    out = []
    for r in rows:
        r["flags"] = job_flags(r)
        wp = rules_extract.extract(r["title"], r["text"], r["location"]).get("workplace") if r["text"] else None
        row = to_row(r, {"remote_policy": wp} if wp else None)
        row["structured_metadata"]["selfhost_board"] = board_id
        out.append(row)
    return out


async def crawl_board(conn, board: Dict, limiter, has_browser: bool = False, progress: Optional[Progress] = None) -> Dict:
    res = {"seen": 0, "new": 0, "expired": 0, "error": None}
    p = progress or Progress(None)
    name = board["company"]
    if board["needs_browser"] and not has_browser:
        res["error"] = NEEDS_BROWSER_NOTE
        p.event(f"Skipped {name}: needs a browser")
        return res
    entry = board["entry"]
    listing_url = entry.get("api") or entry.get("careers_url") or entry.get("url") or ""
    for attempt in (1, 2):
        p.board(board, "fetching_listings", attempt=attempt)
        await limiter.wait(listing_url)
        data, error = await list_board(entry, _env("CRAWL_BOARD_TIMEOUT", 600))
        if not error or attempt == 2 or not _TRANSIENT.search(error):
            break
        p.event(f"Retry {name}: {error[:80]}")
        await asyncio.sleep(_env("CRAWL_RETRY_DELAY", 5))
    if error:
        res["error"] = f"{BLOCKED_NOTE} ({error})" if identifying() and _BLOCKED.search(error) else error
        p.event(f"{name} failed: {res['error'][:120]}")
        return res
    rows = listing_rows(board, data)
    p.board(board, "fetching_listings", jobs=len(rows))
    p.event(f"Fetched {len(rows):,} jobs from {name}")
    fps = [r["fingerprint"] for r in rows]
    with conn.cursor() as cur:
        cur.execute("SELECT job_fingerprint, raw_description IS NOT NULL FROM jobs WHERE job_fingerprint = ANY(%s)", (fps,))
        stored = dict(cur.fetchall())
        cur.execute("SELECT job_fingerprint FROM jobs WHERE status = 'active' AND structured_metadata->>'selfhost_board' = %s", (board["id"],))
        active = {r[0] for r in cur}
    # Pages are fetched only for jobs we hold no description for: a stored one is kept (pg's COALESCE), so a re-crawl is one listing call.
    need = [r for r in rows if not stored.get(r["fingerprint"])]
    max_fetch = int(_env("CRAWL_MAX_FETCH", 300))
    pages = min(max_fetch, sum(1 for r in need if not r["text"] or r["cut"]))
    if pages:
        p.board(board, "fetching_descriptions", pages_done=0, pages_total=pages)
        p.event(f"Fetching {pages:,} descriptions from {name}")
    blocked = await fill_descriptions(need, limiter, max_fetch,
                                      on_page=lambda i, n: p.board(board, "fetching_descriptions", pages_done=i, pages_total=n))
    if blocked and identifying():
        res["error"] = f"{BLOCKED_NOTE} ({blocked} description pages)"
    live = [r for r in rows if not r.get("closed")]
    p.board(board, "saving", jobs=len(live))
    upserts = job_rows(board["id"], live)
    for i in range(0, len(upserts), 500):
        pg.upsert_jobs(conn, upserts[i:i + 500])
    res["seen"] = len(live)
    res["new"] = sum(1 for r in live if r["fingerprint"] not in stored)
    # Expiry only on a listing the board answered in full: a failed, cut (truncated) or empty listing proves nothing.
    # ponytail: no partial-listing brake as in database/freshness.py; a wrongly closed job reopens when it is listed again.
    gone = active - {r["fingerprint"] for r in live}
    if live and gone and not data.get("truncated"):
        p.board(board, "expiring")
        res["expired"] = pg.expire_jobs(conn, sorted(gone))
    if res["new"] or res["expired"]:
        p.event(f"{name}: {res['new']:,} new, {res['expired']:,} closed")
    return res


# ---- one run ---------------------------------------------------------------------------------------------------

async def crawl(conn, boards: List[Dict], limiter=None, has_browser: Optional[bool] = None) -> Dict:
    """Crawls `boards`, recording the run in selfhost_crawl_runs. Returns the totals."""
    has_browser = os.environ.get("SELFHOST_BROWSER") == "1" if has_browser is None else has_browser
    limiter = limiter or runner.DomainRateLimiter(min_delay_seconds=_env("CRAWL_DOMAIN_DELAY", 1.0))
    sem = asyncio.Semaphore(max(1, int(_env("CRAWL_CONCURRENCY", 3))))
    with conn.cursor() as cur:
        cur.execute(_RUN_START, (len(boards),))
        run_id = cur.fetchone()[0]
    totals = {"seen": 0, "new": 0, "expired": 0}
    errors: List[Dict] = [] if boards else [{"error": "no boards selected"}]
    progress = Progress(conn, run_id, len(boards))
    progress.event(f"Crawling {len(boards):,} board{'' if len(boards) == 1 else 's'}")
    progress.write()

    async def one(b):
        async with sem:
            t0 = time.monotonic()
            try:
                r = await crawl_board(conn, b, limiter, has_browser, progress)
            except Exception as e:  # one broken board never stops the run
                log.exception(f"{b['company']}: crawl failed")
                r = {"seen": 0, "new": 0, "expired": 0, "error": f"{type(e).__name__}: {e}"[:300]}
            for k in totals:
                totals[k] += r[k]
            if r["error"]:
                errors.append({"board": b["id"], "company": b["company"], "error": r["error"]})
            progress.finish_board(b, r)
            log.info(f"{b['company']}: {r['seen']} listed, {r['new']} new, {r['expired']} expired"
                     f"{' (' + r['error'] + ')' if r['error'] else ''} in {time.monotonic() - t0:.1f}s")
            with conn.cursor() as cur:
                cur.execute(_RUN_PROGRESS, (totals["seen"], totals["new"], totals["expired"], json.dumps(errors), run_id))

    beat = asyncio.create_task(progress.heartbeat())
    try:
        await asyncio.gather(*(one(b) for b in boards))
    finally:
        beat.cancel()
        with conn.cursor() as cur:
            cur.execute(_RUN_PROGRESS, (totals["seen"], totals["new"], totals["expired"], json.dumps(errors), run_id))
            cur.execute(_RUN_FINISH, (run_id,))
        progress.clear()  # the finished run row is the summary now
    log.info(f"Run {run_id}: {len(boards)} boards, {totals}, {len(errors)} errors")
    return {**totals, "run_id": str(run_id), "errors": errors}


# ---- main loop -------------------------------------------------------------------------------------------------

def tick(conn) -> Optional[Dict]:
    """One poll: a queued request first, then the schedule. Returns the run totals when a run happened."""
    req = claim_request(conn)
    if req:
        log.info(f"Request {req[0]}: {'boards ' + ', '.join(req[1]) if req[1] else 'all selected boards'}")
        return asyncio.run(crawl(conn, boards_for(conn, req[1])))
    if schedule_due(conn):
        log.info("Scheduled run")
        return asyncio.run(crawl(conn, boards_for(conn, None)))
    return None


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(name)s] %(message)s", stream=sys.stdout, force=True)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    os.environ.setdefault("CRAWLER_MODE", "selfhost")  # fetcher/ip_guard.py: no private/metadata addresses
    os.environ.setdefault("CAREERAGENT_USER_AGENT", USER_AGENT)  # node children (bridge, detail modules) inherit it
    presets = load_presets()
    conn, next_catalog, bundled = None, 0.0, True
    log.info(f"CareerAgent self-host crawler {VERSION}")
    while True:
        try:
            if conn is None or conn.closed:
                conn = pg.connect()
                while not schema_ready(conn):
                    log.info("Waiting for the API to finish the schema (selfhost_state.schema_ready)")
                    time.sleep(5)
                n = close_stale_runs(conn)
                if n:
                    log.info(f"Closed {n} run(s) left open by an earlier stop")
            if time.time() >= next_catalog:
                loading = Progress(conn, phase="loading_catalog")  # shown only while a crawl request waits on it
                loading.write()
                try:
                    refresh_catalog(conn, presets, bundled=bundled)
                finally:
                    loading.clear()
                next_catalog, bundled = time.time() + CATALOG_EVERY_S, False
            if tick(conn) is None:
                time.sleep(POLL_S)
        except KeyboardInterrupt:
            return
        except Exception as e:  # database restart, network blip: reconnect and carry on
            log.error(f"{type(e).__name__}: {e}; retrying in {POLL_S}s")
            try:
                conn and conn.close()
            except Exception:
                pass
            conn = None
            time.sleep(POLL_S)


if __name__ == "__main__":
    main()
