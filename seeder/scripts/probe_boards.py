#!/usr/bin/env python3
"""Probe harvested ATS board candidates; emit providers-enumerated.json.

Reads `.data/discovery/candidates-<platform>.jsonl` (see ENUM_BRIEF contract #1),
probes each (platform, slug) once against the platform's public API, and appends
results to `.data/discovery/probed.jsonl` (contract #2). Append-only and
resumable: already-probed pairs are skipped on restart.

`--emit` reads probed.jsonl and writes `providers-enumerated.json` (contract #3):
entries shaped exactly like curated providers.json entries for that platform,
plus {"tier": "enumerated", "jobs_found": N}, excluding slugs already curated.

Usage:
    python scripts/probe_boards.py [--in DIR] [--limit N] [--platforms x,y]
                                   [--rps N] [--workers N] [--emit]
"""
import argparse
import asyncio
from collections import Counter
import html
import itertools
import json
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import httpx

USER_AGENT = "CareerAgentSeeder/1.0 (+https://careeragent.fyi)"
DEFAULT_DIR = Path(".data/discovery")
PROBED_NAME = "probed.jsonl"
EMIT_FILE = Path("providers-enumerated.json")
PROVIDERS_JSON = Path("providers.json")
# personio is split by TLD (.de and .com are separate tenant namespaces);
# `--platforms personio` expands to both.
PLATFORMS = ("greenhouse", "lever", "ashby", "smartrecruiters", "workable",
             "recruitee", "teamtailor", "personio_de", "personio_com", "softgarden")
PLATFORM_ALIASES = {"personio": ("personio_de", "personio_com")}
# Per-tenant-subdomain platforms: the slug becomes a DNS label, so it must be one.
SUBDOMAIN_PLATFORMS = {"recruitee", "teamtailor", "personio_de", "personio_com",
                       "softgarden"}
# Platforms answering with XML/HTML rather than JSON.
TEXT_PLATFORMS = {"teamtailor", "personio_de", "personio_com", "softgarden"}

PER_HOST_CONCURRENCY = 3  # default; --workers overrides
BLOCK_AFTER = 12           # consecutive 403/429 before a host is blocked
JITTER_RANGE = (0.1, 0.3)  # seconds before each request
MAX_RETRIES = 3            # on 429/5xx, exponential backoff
DEFAULT_TIMEOUT = 15.0
ASHBY_TIMEOUT = 35.0       # Ashby's posting-api has a ~10s+ latency floor

SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
DNS_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")

# Location strings that mean "a job in India" (used for the `india` count).
INDIA_RE = re.compile(
    r"\bIndia\b|\b(?:Bengaluru|Bangalore|Mumbai|Pune|Hyderabad|Chennai|Gurgaon|"
    r"Gurugram|Noida|Kolkata|Ahmedabad|Kochi|Jaipur|Coimbatore|Chandigarh|"
    r"Thiruvananthapuram|Trivandrum|Indore|Mohali|New Delhi|Delhi NCR)\b", re.I)


# ---------------------------------------------------------------- endpoints --

def probe_url(platform, slug):
    return {
        "greenhouse": f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs",
        "lever": f"https://api.lever.co/v0/postings/{slug}?mode=json",
        "ashby": f"https://api.ashbyhq.com/posting-api/job-board/{slug}",
        "smartrecruiters": f"https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=1",
        "workable": f"https://apply.workable.com/api/v1/widget/accounts/{slug}?details=false",
        "recruitee": f"https://{slug}.recruitee.com/api/offers/",
        "teamtailor": f"https://{slug}.teamtailor.com/jobs.rss",
        "personio_de": f"https://{slug}.jobs.personio.de/xml",
        "personio_com": f"https://{slug}.jobs.personio.com/xml",
        "softgarden": f"https://{slug}.softgarden.io/de/widgets/jobs",
    }[platform]


def parse_response(platform, data, slug):
    """Pure parser: platform API JSON -> {"ok", "jobs", "name", "error"}.

    Verified response shapes (2026-10, by hand):
      greenhouse: {"jobs": [...]}                         (404 = dead board)
      lever:      [posting, ...]                          (404 = dead board)
      ashby:      {"jobs": [...], "apiVersion": ...}      (404 = dead board)
      smartrecruiters: {"totalFound": N, "content": [{"company": {"name": ...}}]}
                  — returns 200 with totalFound 0 for unknown companies too,
                    so empty and dead are indistinguishable here.
      workable:   {"name": ..., "jobs": [...]}            (404 = dead board)
      recruitee:  {"offers": [{"company_name", "title", "location",
                  "country_code", ...}]}                  (404 = dead board)
      teamtailor: RSS <channel><title>Company</title><item>..</item>
                  (404 = dead; a text body, not JSON)
      personio:   <workzag-jobs><position><subcompany>..<office>..<name>..
                  (404 = dead; XML text; .de and .com are separate namespaces)
      softgarden: server-rendered widget HTML, one <div class="matchElement"
                  id="job_id_N"> per posting, <title>Karriere Board | Company
                  (404 = dead)

    The four newer platforms also return optional extras the curation step
    uses: "title" (first posting), "loc" (sample of distinct locations) and
    "india" (postings whose location is in India). They are additive —
    consumers of the base contract ignore them.
    """
    if platform == "greenhouse":
        jobs = data.get("jobs")
        if not isinstance(jobs, list):
            raise ValueError("no jobs[] in greenhouse response")
        return {"ok": True, "jobs": len(jobs), "name": slug, "error": None}
    if platform == "lever":
        if not isinstance(data, list):
            raise ValueError("lever response is not a list")
        return {"ok": True, "jobs": len(data), "name": slug, "error": None}
    if platform == "ashby":
        jobs = data.get("jobs")
        if not isinstance(jobs, list):
            raise ValueError("no jobs[] in ashby response")
        return {"ok": True, "jobs": len(jobs), "name": slug, "error": None}
    if platform == "smartrecruiters":
        total = data.get("totalFound")
        if not isinstance(total, int):
            raise ValueError("no totalFound in smartrecruiters response")
        name = slug
        content = data.get("content") or []
        if content and isinstance(content[0], dict):
            name = (content[0].get("company") or {}).get("name") or slug
        if total == 0:
            # SR answers 200/totalFound:0 for unknown slugs as well.
            return {"ok": False, "jobs": 0, "name": name,
                    "error": "empty_or_unknown (SR returns 200 for unknown companies)"}
        return {"ok": True, "jobs": total, "name": name, "error": None}
    if platform == "workable":
        jobs = data.get("jobs")
        if not isinstance(jobs, list):
            raise ValueError("no jobs[] in workable response")
        return {"ok": True, "jobs": len(jobs),
                "name": data.get("name") or slug, "error": None}
    if platform in TEXT_PLATFORMS:
        return parse_text_response(platform, data)
    if platform == "recruitee":
        return parse_recruitee(data, slug)
    raise ValueError(f"unknown platform: {platform}")


# ----------------------------------------------- recruitee / xml / html ------

def _extras(rows):
    """rows: [(title, location_text)] -> {"title","loc","india"}."""
    locs = []
    for _, loc in rows:
        if loc and loc not in locs:
            locs.append(loc)
    return {"title": rows[0][0] if rows else "",
            "loc": "; ".join(locs)[:300],
            "india": sum(1 for _, loc in rows if INDIA_RE.search(loc or ""))}


def _clean(s):
    s = re.sub(r"<!\[CDATA\[(.*?)\]\]>", r"\1", s or "", flags=re.S)
    return html.unescape(re.sub(r"<[^>]*>", " ", html.unescape(s))).strip()


def _tag(block, tag):
    m = re.search(rf"<{tag}\b[^>]*>(.*?)</{tag}>", block, re.S | re.I)
    return _clean(m.group(1)) if m else ""


def parse_recruitee(data, slug):
    offers = data.get("offers") if isinstance(data, dict) else None
    if not isinstance(offers, list):
        raise ValueError("no offers[] in recruitee response")
    offers = [o for o in offers if isinstance(o, dict)]
    rows = []
    for o in offers:
        loc = o.get("location") or ", ".join(
            x for x in (o.get("city"), o.get("country")) if x)
        if o.get("country_code") == "IN" and not INDIA_RE.search(loc or ""):
            loc = f"{loc}, India".strip(", ")
        rows.append((o.get("title") or "", loc))
    name = next((o["company_name"] for o in offers if o.get("company_name")), slug)
    return {"ok": True, "jobs": len(offers), "name": name, "error": None,
            **_extras(rows)}


def parse_text_response(platform, text):
    """XML/HTML bodies (teamtailor, personio, softgarden) -> result dict.

    A body that lacks the platform's own document marker is an error, not an
    empty board, so a generic 200 page can never pass for a tenant.
    """
    if not isinstance(text, str):
        raise ValueError(f"{platform} response is not text")
    if platform == "teamtailor":
        if "<rss" not in text[:2000]:
            raise ValueError("not a teamtailor RSS feed")
        name = _tag(text.split("<item", 1)[0], "title") or "Teamtailor"
        rows = []
        for item in re.findall(r"<item\b.*?</item>", text, re.S | re.I):
            place = ", ".join(x for x in (_tag(item, "tt:city"), _tag(item, "tt:country")) if x)
            rows.append((_tag(item, "title"), place))
        return {"ok": True, "jobs": len(rows), "name": name, "error": None,
                **_extras(rows)}
    if platform in ("personio_de", "personio_com"):
        if "<workzag-jobs" not in text[:2000]:
            raise ValueError("not a personio workzag-jobs feed")
        # Mask CDATA behind placeholders so a literal "</position>" inside a
        # description can't split a block; restore only for the short fields.
        cdata = []
        masked = re.sub(r"<!\[CDATA\[.*?\]\]>",
                        lambda m: f"\x00{cdata.append(m.group(0)) or len(cdata) - 1}\x00",
                        text, flags=re.S)
        unmask = lambda x: re.sub(r"\x00(\d+)\x00", lambda m: cdata[int(m.group(1))], x)
        rows, name = [], ""
        for block in re.findall(r"<position\b.*?</position>", masked, re.S):
            block = re.sub(r"<jobDescriptions.*?</jobDescriptions>", "", block, flags=re.S)
            name = name or _tag(unmask(block), "subcompany")
            offices = {_clean(unmask(o)) for o in re.findall(r"<office\b[^>]*>(.*?)</office>", block, re.S)}
            rows.append((_tag(unmask(block), "name"),
                         ", ".join(sorted(o for o in offices if o))))
        return {"ok": True, "jobs": len(rows), "name": name or "", "error": None,
                **_extras(rows)}
    if platform == "softgarden":
        if "softgarden" not in text.lower():  # empty boards render no matchHeadline
            raise ValueError("not a softgarden jobs widget")
        title = _tag(text, "title")
        name = title.rsplit("|", 1)[-1].strip() if title else ""
        rows = []
        for block in text.split('<div class="matchElement" id="job_id_')[1:]:
            link = re.search(r"<a href=\"[^\"]*/job/[^\"]+\"[^>]*>(.*?)</a>", block, re.S)
            cities = []
            for c in re.findall(r'class="location-view-item"[^>]*>(.*?)</span>', block, re.S):
                c = _clean(c)
                if c and c not in cities:
                    cities.append(c)
            rows.append((_clean(link.group(1)) if link else "", ", ".join(cities)))
        return {"ok": True, "jobs": len(rows), "name": name, "error": None,
                **_extras(rows)}
    raise ValueError(f"unknown platform: {platform}")


# ------------------------------------------------------------------ loading --

def load_candidates(in_dir, platforms):
    """Read candidates-<platform>.jsonl files, dedupe on (platform, slug)."""
    seen, out = set(), []
    for platform in platforms:
        path = in_dir / f"candidates-{platform}.jsonl"
        if not path.exists():
            continue
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            plat, slug = rec.get("platform"), rec.get("slug")
            if plat != platform or not slug or not SLUG_RE.match(slug):
                continue
            if plat in SUBDOMAIN_PLATFORMS:
                slug = slug.lower()
                if not DNS_LABEL_RE.match(slug):
                    continue
            key = (plat, slug.lower())
            if key not in seen:
                seen.add(key)
                out.append((plat, slug))
    return out


def is_transient(rec):
    """A failed probe worth retrying on resume (network error / 5xx), as
    opposed to a definitive answer (ok, 404/410, redirect, parse mismatch)."""
    err = rec.get("error")
    return bool(err) and not rec.get("ok") and not (
        err in ("404", "410") or err.startswith(("parse:", "http 30", "http 4")))


def load_probed(probed_path):
    """Return {(platform, slug_lower): record} — last record wins."""
    done = {}
    if not probed_path.exists():
        return done
    for line in probed_path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError:
            continue
        if rec.get("platform") and rec.get("slug"):
            done[(rec["platform"], rec["slug"].lower())] = rec
    return done


# ------------------------------------------------------------------ probing --

class Prober:
    def __init__(self, probed_path, rps, workers=PER_HOST_CONCURRENCY):
        self.probed_path = probed_path
        self.workers = workers
        self.min_interval = 1.0 / rps if rps > 0 else 0.0
        self.next_slot = 0.0
        self.rate_lock = asyncio.Lock()
        self.write_lock = asyncio.Lock()
        self.host_sems = {}
        self.consec = Counter()
        self.blocked_hosts = set()
        self.stats = {"done": 0, "ok": 0, "dead": 0, "err": 0}
        self.started = time.monotonic()
        self.total = 0

    def sem_for(self, host):
        # Multi-tenant platforms put each tenant on its own subdomain, so the
        # concurrency limit must key on the platform domain, not the full host.
        host = ".".join(host.split(".")[-2:])
        if host not in self.host_sems:
            self.host_sems[host] = asyncio.Semaphore(self.workers)
        return self.host_sems[host]

    async def pace(self):
        """Global --rps cap: hand out evenly spaced start slots."""
        if self.min_interval <= 0:
            return
        async with self.rate_lock:
            now = time.monotonic()
            self.next_slot = max(self.next_slot + self.min_interval, now)
            wait = self.next_slot - now
        if wait > 0:
            await asyncio.sleep(wait)

    async def get_json(self, client, url, text=False):
        """GET with jitter, rps pacing, and backoff on 429/5xx.

        Returns (status, json|None) — or (status, str|None) with text=True
        (XML/HTML platforms). Raises httpx errors after retries.
        """
        host = urlsplit(url).hostname
        timeout = ASHBY_TIMEOUT if host == "api.ashbyhq.com" else DEFAULT_TIMEOUT
        backoff = 1.0
        for attempt in range(MAX_RETRIES + 1):
            await self.pace()
            await asyncio.sleep(random.uniform(*JITTER_RANGE))
            resp = await client.get(url, timeout=timeout)
            if resp.status_code in (429,) or resp.status_code >= 500:
                if attempt == MAX_RETRIES:
                    return resp.status_code, None
                await asyncio.sleep(backoff * random.uniform(1.0, 1.5))
                backoff *= 2
                continue
            if resp.status_code != 200:
                return resp.status_code, None
            if text:
                return 200, resp.text
            try:
                return 200, resp.json()
            except (json.JSONDecodeError, ValueError):
                return 200, None
        return None, None  # unreachable

    async def probe_one(self, client, platform, slug):
        url = probe_url(platform, slug)
        host = urlsplit(url).hostname
        if host in self.blocked_hosts:
            # Not written to probed.jsonl so a rerun retries this slug.
            self.stats["done"] += 1
            self.stats["err"] += 1
            return
        record = {"platform": platform, "slug": slug, "ok": False, "jobs": 0,
                  "name": slug, "error": None, "probed_at": None}
        write = True
        try:
            async with self.sem_for(host):
                status, data = await self.get_json(
                    client, url, text=platform in TEXT_PLATFORMS)
                if status == 200 and data is not None:
                    self.consec[host] = 0
                    try:
                        record.update(parse_response(platform, data, slug))
                        record["name"] = record["name"] or slug
                    except ValueError as e:
                        record["error"] = f"parse: {e}"
                    if (record["ok"] and record["jobs"] >= 1
                            and platform == "greenhouse"):
                        record["name"] = await self.greenhouse_name(client, slug)
                elif status in (404, 410):
                    self.consec[host] = 0
                    record["error"] = str(status)
                elif status in (403, 429):
                    record["error"] = str(status)
                    self.consec[host] += 1
                    if self.consec[host] >= BLOCK_AFTER:
                        self.blocked_hosts.add(host)
                        print(f"[blocked] {host} kept answering {status}; skipping "
                              f"remaining probes for this host", file=sys.stderr)
                    write = False  # rerun should retry, host may unblock
                else:
                    self.consec[host] = 0
                    record["error"] = f"http {status}"
        except httpx.HTTPError as e:
            record["error"] = f"{type(e).__name__}: {e}"
        if write:
            record["probed_at"] = datetime.now(timezone.utc).isoformat()
            async with self.write_lock:
                with self.probed_path.open("a") as f:
                    f.write(json.dumps(record) + "\n")
        self.stats["done"] += 1
        if write and record["ok"]:
            self.stats["ok"] += 1
        elif write and record["error"] in ("404", "410"):
            self.stats["dead"] += 1
        else:
            self.stats["err"] += 1
        if self.stats["done"] % 100 == 0:
            self.progress()

    async def greenhouse_name(self, client, slug):
        """Board display name via /v1/boards/{slug}; best effort, else slug."""
        try:
            status, data = await self.get_json(
                client, f"https://boards-api.greenhouse.io/v1/boards/{slug}")
            if status == 200 and isinstance(data, dict) and data.get("name"):
                return data["name"]
        except httpx.HTTPError:
            pass
        return slug

    def progress(self):
        s, elapsed = self.stats, time.monotonic() - self.started
        rate = s["done"] / elapsed if elapsed > 0 else 0
        remaining = self.total - s["done"]
        eta = f"{int(remaining / rate) // 60}m{int(remaining / rate) % 60:02d}s" if rate > 0 else "?"
        print(f"[probe] {s['done']}/{self.total} done | ok {s['ok']} | "
              f"dead {s['dead']} | err {s['err']} | {rate:.1f}/s | ETA {eta}",
              file=sys.stderr)


async def run_probe(candidates, probed_path, rps, workers=PER_HOST_CONCURRENCY):
    prober = Prober(probed_path, rps, workers)
    prober.total = len(candidates)
    limits = httpx.Limits(max_connections=20)
    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT},
                                 follow_redirects=False, limits=limits) as client:
        await asyncio.gather(*(prober.probe_one(client, p, s)
                               for p, s in candidates))
    prober.progress()
    return prober.stats


# ------------------------------------------------------------------- emit ----

# How curated providers.json entries reference each platform, for exclusion.
EXISTING_SLUG_PATTERNS = {
    "greenhouse": [r"greenhouse\.io/v1/boards/([^/?#]+)",
                   r"job-boards(?:\.eu)?\.greenhouse\.io/([^/?#]+)",
                   r"boards\.greenhouse\.io/([^/?#]+)"],
    "lever": [r"api\.(?:eu\.)?lever\.co/v0/postings/([^/?#]+)",
              r"jobs\.(?:eu\.)?lever\.co/([^/?#]+)"],
    "ashby": [r"jobs\.ashbyhq\.com/([^/?#]+)",
              r"api\.ashbyhq\.com/posting-api/job-board/([^/?#]+)"],
    "smartrecruiters": [r"(?:careers|jobs)\.smartrecruiters\.com/([^/?#]+)",
                        r"api\.smartrecruiters\.com/v1/companies/([^/?#]+)"],
    "workable": [r"apply\.workable\.com/(?:api/v1/widget/accounts/)?([^/?#]+)"],
    "recruitee": [r"([a-z0-9-]+)\.recruitee\.com"],
    "teamtailor": [r"([a-z0-9-]+)\.teamtailor\.com"],
    "personio_de": [r"([a-z0-9-]+)\.jobs\.personio\.de"],
    "personio_com": [r"([a-z0-9-]+)\.jobs\.personio\.com"],
    "softgarden": [r"([a-z0-9-]+)\.softgarden\.io"],
}


def existing_slugs(providers):
    """{(platform, slug_lower)} already referenced by curated providers.json."""
    out = set()
    for entry in providers:
        strings = [v for v in entry.values() if isinstance(v, str)]
        for platform, patterns in EXISTING_SLUG_PATTERNS.items():
            for pat in patterns:
                for s in strings:
                    for m in re.finditer(pat, s, re.I):
                        out.add((platform, m.group(1).lower()))
    return out


def build_entry(platform, slug, name, jobs_found):
    """One providers.json-shaped entry. Shapes mirror curated entries:
    greenhouse/lever use provider+api (see Stripe/Meesho); ashby,
    smartrecruiters and workable use the careers `url` their provider
    modules auto-detect from (sources/providers/*.mjs resolveApiUrl),
    with an explicit `provider` pin.
    """
    base = {"company": name, "provider": platform}
    if platform == "greenhouse":
        base["api"] = f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true"
    elif platform == "lever":
        base["api"] = f"https://api.lever.co/v0/postings/{slug}"
    elif platform == "ashby":
        base["url"] = f"https://jobs.ashbyhq.com/{slug}"
    elif platform == "smartrecruiters":
        base["url"] = f"https://careers.smartrecruiters.com/{slug}"
    elif platform == "workable":
        base["url"] = f"https://apply.workable.com/{slug}/"
    elif platform in SUBDOMAIN_PLATFORMS:
        # Curated entries for these use careers_url (what the modules read).
        base["provider"] = platform.split("_")[0]  # personio_de -> personio
        base["careers_url"] = {
            "recruitee": f"https://{slug}.recruitee.com",
            "teamtailor": f"https://{slug}.teamtailor.com",
            "personio_de": f"https://{slug}.jobs.personio.de",
            "personio_com": f"https://{slug}.jobs.personio.com",
            "softgarden": f"https://{slug}.softgarden.io/de/widgets/jobs",
        }[platform]
    else:
        raise ValueError(f"unknown platform: {platform}")
    base["tier"] = "enumerated"
    base["jobs_found"] = jobs_found
    return base


def emit(probed, providers):
    """probed records + curated providers.json -> providers-enumerated entries."""
    curated = existing_slugs(providers)
    entries = []
    for (platform, slug_lower), rec in probed.items():
        if not rec.get("ok") or rec.get("jobs", 0) < 1:
            continue
        if (platform, slug_lower) in curated:
            continue
        entry = build_entry(platform, rec["slug"],
                            rec.get("name") or rec["slug"], rec["jobs"])
        if "india" in rec:  # extras from the newer platforms, for curation
            entry["india_jobs"] = rec["india"]
            entry["sample"] = {"title": rec.get("title", ""), "loc": rec.get("loc", "")}
        entries.append(entry)
    # Personio serves many tenants on both .de and .com with the same feed; emit
    # one board per company or the duplicates would close each other's jobs.
    de = {e.get("careers_url", "").split("//")[1].split(".")[0] for e in entries
          if e.get("careers_url", "").endswith(".jobs.personio.de")}
    entries = [e for e in entries if not (
        e.get("careers_url", "").endswith(".jobs.personio.com")
        and e.get("careers_url", "").split("//")[1].split(".")[0] in de)]
    entries.sort(key=lambda e: e["jobs_found"], reverse=True)
    return entries


# -------------------------------------------------------------------- main ---

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--in", dest="in_dir", default=str(DEFAULT_DIR),
                    help="discovery dir with candidates-*.jsonl (default %(default)s)")
    ap.add_argument("--limit", type=int, default=0, help="probe at most N candidates")
    ap.add_argument("--platforms", default=",".join(PLATFORMS),
                    help="comma-separated platform filter")
    ap.add_argument("--rps", type=float, default=3.0,
                    help="global requests-per-second cap (default %(default)s)")
    ap.add_argument("--workers", type=int, default=PER_HOST_CONCURRENCY,
                    help="max concurrent requests per host (default %(default)s)")
    ap.add_argument("--emit", action="store_true",
                    help="write providers-enumerated.json from probed.jsonl")
    args = ap.parse_args(argv)

    in_dir = Path(args.in_dir)
    probed_path = in_dir / PROBED_NAME
    platforms = []
    for p in (x.strip() for x in args.platforms.split(",") if x.strip()):
        platforms.extend(PLATFORM_ALIASES.get(p, (p,)))
    bad = [p for p in platforms if p not in PLATFORMS]
    if bad:
        ap.error(f"unknown platform(s): {', '.join(bad)}")

    if args.emit:
        probed = {k: v for k, v in load_probed(probed_path).items()
                  if k[0] in platforms}
        providers = json.loads(PROVIDERS_JSON.read_text()) if PROVIDERS_JSON.exists() else []
        entries = emit(probed, providers)
        EMIT_FILE.write_text(json.dumps(entries, indent=2) + "\n")
        print(f"[emit] wrote {len(entries)} entries to {EMIT_FILE} "
              f"(from {len(probed)} probed, {len(providers)} curated excluded-against)")
        return 0

    candidates = load_candidates(in_dir, platforms)
    already = load_probed(probed_path)
    todo = [(p, s) for p, s in candidates
            if (p, s.lower()) not in already or is_transient(already[(p, s.lower())])]
    # Round-robin across platforms (each in rank order) so stopping partway
    # leaves the best-ranked slice of every platform probed, not one platform.
    by_plat = {}
    for c in todo:
        by_plat.setdefault(c[0], []).append(c)
    todo = [c for row in itertools.zip_longest(*by_plat.values()) for c in row if c]
    if args.limit > 0:
        todo = todo[:args.limit]
    print(f"[probe] {len(candidates)} candidates, {len(already)} already probed, "
          f"{len(todo)} to go (rps cap {args.rps})", file=sys.stderr)
    if not todo:
        return 0
    probed_path.parent.mkdir(parents=True, exist_ok=True)
    stats = asyncio.run(run_probe(todo, probed_path, args.rps, args.workers))
    print(f"[probe] finished: {stats}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
