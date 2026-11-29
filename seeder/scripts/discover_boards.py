#!/usr/bin/env python3
"""Discover ATS board candidates (greenhouse/lever/ashby/smartrecruiters/workable).

Sources:
  1. Sitemaps / robots (fast): jobs.workable.com sitemap(s); SmartRecruiters'
     www robots.txt company-id Disallow list. (No global SmartRecruiters or
     Workable *company* sitemap exists as of 2026-10 — jobs.workable.com serves
     the same search-page sitemap for every /sitemap*.xml path, and
     careers.smartrecruiters.com soft-200s HTML for everything. CDX is the main
     source for those platforms.)
  2. Common Crawl CDX (slow, resumable): host patterns per platform against the
     most recent crawls.

Output (contract): .data/discovery/candidates-<platform>.jsonl, one line per
candidate: {"platform", "slug", "source": "cdx|sitemap", "url"}, deduped on
(platform, slug). Resumable: existing files are loaded as the dedupe set, and
finished CDX (index, pattern, page) triples are tracked in
.data/discovery/cdx_state.json.

Usage:
  python scripts/discover_boards.py [--platforms greenhouse,lever,...]
      [--sitemaps-only] [--cdx-only] [--max-pages N] [--cdx-crawls N]
"""
from __future__ import annotations

import argparse
import gzip
import json
import random
import re
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import httpx

USER_AGENT = "CareerAgentSeeder/1.0 (+https://careeragent.fyi)"
DATA_DIR = Path(".data/discovery")
PLATFORMS = ("greenhouse", "lever", "ashby", "smartrecruiters", "workable")

CDX_PATTERNS = {
    "greenhouse": ["boards.greenhouse.io/*", "job-boards.greenhouse.io/*"],
    "lever": ["jobs.lever.co/*"],
    "ashby": ["jobs.ashbyhq.com/*"],
    "smartrecruiters": ["careers.smartrecruiters.com/*"],
    "workable": ["apply.workable.com/*"],
}

# slugs are ASCII-ish tokens; ashby orgs may contain spaces/& after URL-decode
SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,99}$")
ASHBY_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-&+' ]{0,99}$")
# first path segments that are platform pages, not boards
NOT_SLUGS = {
    "embed", "api", "app", "assets", "static", "favicon.ico", "robots.txt",
    "sitemap.xml", "login", "signup", "search", "terms", "privacy", "j",
    "view", "company", "jobs", "404", "error",
}


# ---------------------------------------------------------------- extraction

def extract_slug(url: str):
    """Map a URL to (platform, slug) or None. Pure, unit-tested."""
    try:
        parts = urlsplit(url.strip())
    except ValueError:
        return None
    host = parts.hostname or ""
    segs = [s for s in parts.path.split("/") if s]

    def first():
        return unquote(segs[0]).strip() if segs else ""

    if host in ("boards.greenhouse.io", "job-boards.greenhouse.io"):
        slug = first()
        if slug == "embed":  # /embed/job_board?for=<token>
            slug = unquote(parse_qs(parts.query).get("for", [""])[0]).strip()
        platform = "greenhouse"
    elif host == "jobs.lever.co":
        slug, platform = first(), "lever"
    elif host == "jobs.ashbyhq.com":
        slug, platform = first(), "ashby"
        if slug.lower() not in NOT_SLUGS and ASHBY_SLUG_RE.match(slug):
            return platform, slug
        return None
    elif host == "careers.smartrecruiters.com":
        slug, platform = first(), "smartrecruiters"
    elif host == "apply.workable.com":
        slug, platform = first(), "workable"
    else:
        return None

    if not slug or slug.lower() in NOT_SLUGS or not SLUG_RE.match(slug):
        return None
    return platform, slug


# ------------------------------------------------------------------ sitemaps

def _strip_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_sitemap(content: bytes):
    """Parse sitemap XML (gzipped or not). Returns (child_sitemaps, page_urls)."""
    if content[:2] == b"\x1f\x8b":
        content = gzip.decompress(content)
    root = ET.fromstring(content)
    locs = [
        el.text.strip()
        for el in root.iter()
        if _strip_ns(el.tag) == "loc" and el.text and el.text.strip()
    ]
    if _strip_ns(root.tag) == "sitemapindex":
        return locs, []
    return [], locs


def parse_sr_robots(text: str):
    """Company ids from www.smartrecruiters.com robots.txt Disallow lines."""
    ids = []
    for line in text.splitlines():
        line = line.strip()
        if not line.lower().startswith("disallow:"):
            continue
        path = line.split(":", 1)[1].strip()
        m = re.fullmatch(r"/([A-Za-z0-9][A-Za-z0-9_.\-]*)/\*", path)
        if m:
            ids.append(m.group(1))
    return ids


# ------------------------------------------------------------------ HTTP

def fetch(client: httpx.Client, url: str, params=None, tries=5, base_sleep=2.0):
    """GET with backoff on 429/5xx/timeouts. Returns Response or None."""
    for attempt in range(tries):
        try:
            r = client.get(url, params=params)
            if r.status_code == 200:
                return r
            if r.status_code in (403, 404, 410):
                print(f"  [skip] {r.status_code} {url}", file=sys.stderr)
                return None
            print(f"  [retry] {r.status_code} {url}", file=sys.stderr)  # 429/5xx
        except httpx.HTTPError as e:
            print(f"  [retry] {type(e).__name__} {url}", file=sys.stderr)
        sleep = base_sleep * (2 ** attempt) + random.uniform(0, 1)
        time.sleep(sleep)
    print(f"  [give up] {url}", file=sys.stderr)
    return None


# ------------------------------------------------------------------ output

class CandidateSink:
    """Append-only JSONL files, deduped on (platform, slug), resumable."""

    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        data_dir.mkdir(parents=True, exist_ok=True)
        self.seen = set()
        self.new_counts = {p: 0 for p in PLATFORMS}
        for p in PLATFORMS:
            f = self._path(p)
            if f.exists():
                for line in f.read_text().splitlines():
                    try:
                        rec = json.loads(line)
                        self.seen.add((rec["platform"], rec["slug"]))
                    except (json.JSONDecodeError, KeyError):
                        continue

    def _path(self, platform: str) -> Path:
        return self.data_dir / f"candidates-{platform}.jsonl"

    def add(self, platform: str, slug: str, source: str, url: str) -> bool:
        key = (platform, slug)
        if key in self.seen:
            return False
        self.seen.add(key)
        self.new_counts[platform] += 1
        with self._path(platform).open("a") as f:
            f.write(json.dumps({"platform": platform, "slug": slug,
                                "source": source, "url": url}) + "\n")
        return True

    def totals(self):
        return {p: sum(1 for pp, _ in self.seen if pp == p) for p in PLATFORMS}


# ------------------------------------------------------------------ sources

def run_sitemaps(client: httpx.Client, sink: CandidateSink, platforms):
    if "workable" in platforms:
        print("[sitemap] jobs.workable.com ...")
        queue = ["https://jobs.workable.com/sitemap.xml"]
        seen_maps, found = set(), 0
        while queue:
            sm = queue.pop()
            if sm in seen_maps:
                continue
            seen_maps.add(sm)
            r = fetch(client, sm)
            if r is None:
                continue
            try:
                children, pages = parse_sitemap(r.content)
            except ET.ParseError:
                print(f"  [skip] unparseable sitemap {sm}", file=sys.stderr)
                continue
            queue.extend(children)
            for u in pages:
                hit = extract_slug(u)
                if hit and sink.add(hit[0], hit[1], "sitemap", u):
                    found += 1
            time.sleep(0.3)
        print(f"  workable slugs from sitemap: {found} "
              "(expected ~0: the public sitemap only lists search pages)")

    if "smartrecruiters" in platforms:
        print("[sitemap] www.smartrecruiters.com/robots.txt ...")
        r = fetch(client, "https://www.smartrecruiters.com/robots.txt")
        found = 0
        if r is not None:
            for cid in parse_sr_robots(r.text):
                if sink.add("smartrecruiters", cid, "sitemap",
                            f"https://careers.smartrecruiters.com/{cid}"):
                    found += 1
        print(f"  smartrecruiters ids from robots: {found}")


def load_state(path: Path):
    if path.exists():
        try:
            return set(map(tuple, json.loads(path.read_text())))
        except (json.JSONDecodeError, ValueError):
            pass
    return set()


def save_state(path: Path, done):
    path.write_text(json.dumps(sorted(done)))


def run_cdx(client: httpx.Client, sink: CandidateSink, platforms,
            max_pages=None, num_crawls=3):
    r = fetch(client, "https://index.commoncrawl.org/collinfo.json")
    if r is None:
        print("[cdx] could not fetch collinfo.json, aborting CDX", file=sys.stderr)
        return
    apis = [c["cdx-api"] for c in r.json()[:num_crawls]]
    print(f"[cdx] using crawls: {[a.rsplit('/', 1)[-1] for a in apis]}")

    state_path = sink.data_dir / "cdx_state.json"
    done = load_state(state_path)
    last_req = 0.0

    def throttle():
        nonlocal last_req
        wait = 1.0 - (time.monotonic() - last_req)  # ~1 req/s
        if wait > 0:
            time.sleep(wait + random.uniform(0.1, 0.3))
        last_req = time.monotonic()

    for api in apis:
        for platform in platforms:
            for pattern in CDX_PATTERNS[platform]:
                base = {"url": pattern, "output": "json", "fl": "url",
                        "collapse": "urlkey"}
                throttle()
                # ponytail: CDX outages can outlast this backoff (~5 min);
                # the run is resumable, so just rerun later.
                r = fetch(client, api, params={**base, "showNumPages": "true"},
                          tries=6, base_sleep=5)
                if r is None:
                    continue
                try:
                    pages = int(json.loads(r.text.splitlines()[0])["pages"])
                except (json.JSONDecodeError, KeyError, IndexError, ValueError):
                    print(f"  [cdx] bad page count for {pattern} on {api}",
                          file=sys.stderr)
                    continue
                todo = range(min(pages, max_pages) if max_pages else pages)
                print(f"[cdx] {pattern} @ {api.rsplit('/', 1)[-1]}: "
                      f"{pages} pages, fetching {len(todo)}")
                for page in todo:
                    key = (api, pattern, page)
                    if key in done:
                        continue
                    throttle()
                    r = fetch(client, api, params={**base, "page": str(page)},
                              tries=6, base_sleep=5)
                    if r is None:
                        continue  # not marked done -> retried on next run
                    added = 0
                    for line in r.text.splitlines():
                        try:
                            u = json.loads(line)["url"]
                        except (json.JSONDecodeError, KeyError):
                            continue
                        hit = extract_slug(u)
                        if hit and sink.add(hit[0], hit[1], "cdx", u):
                            added += 1
                    done.add(key)
                    save_state(state_path, done)
                    print(f"  page {page + 1}/{pages}: +{added} new")


# ------------------------------------------------------------------ main

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--platforms", default=",".join(PLATFORMS),
                    help="comma-separated subset of " + ",".join(PLATFORMS))
    ap.add_argument("--sitemaps-only", action="store_true")
    ap.add_argument("--cdx-only", action="store_true")
    ap.add_argument("--max-pages", type=int, default=None,
                    help="cap CDX pages per (crawl, pattern)")
    ap.add_argument("--cdx-crawls", type=int, default=3,
                    help="how many recent crawls to query (default 3)")
    args = ap.parse_args(argv)

    platforms = [p.strip() for p in args.platforms.split(",") if p.strip()]
    bad = set(platforms) - set(PLATFORMS)
    if bad:
        ap.error(f"unknown platform(s): {', '.join(sorted(bad))}")

    sink = CandidateSink(DATA_DIR)
    with httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=60,
                      follow_redirects=True) as client:
        if not args.cdx_only:
            run_sitemaps(client, sink, platforms)
        if not args.sitemaps_only:
            run_cdx(client, sink, platforms,
                    max_pages=args.max_pages, num_crawls=args.cdx_crawls)

    print("\nCandidate totals (including previous runs):")
    for p, n in sink.totals().items():
        if p in platforms:
            print(f"  {p:16s} {n}")


if __name__ == "__main__":
    main()
