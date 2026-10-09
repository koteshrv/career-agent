#!/usr/bin/env python3
"""Harvest ATS board slugs from public GitHub seed-list datasets.

Downloads raw files (no auth) from known public repos, extracts
greenhouse/lever/ashby/smartrecruiters/workable board tokens, and appends
candidates to .data/discovery/candidates-<platform>.jsonl per the shared
discovery contract (dedupe on platform+slug, source="seedlist").

Usage: python scripts/harvest_seed_lists.py [--sources a,b,c] [--out dir]
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
import tarfile
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote

import httpx

USER_AGENT = "CareerAgentSeeder/1.0 (+https://careeragent.fyi)"
DEFAULT_OUT = Path(".data/discovery")

# --- extraction ---------------------------------------------------------

_SLUG = r"[A-Za-z0-9._-]+"
PATTERNS: list[tuple[str, re.Pattern]] = [
    # greenhouse embed links carry the token in ?for=
    ("greenhouse", re.compile(
        r"(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io/embed/job_board\?[^\s\"'<>)\]]*?for=(%s)" % _SLUG, re.I)),
    ("greenhouse", re.compile(
        r"(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io/(%s)" % _SLUG, re.I)),
    # {company}.greenhouse.io vanity subdomains (no dots: one label only)
    ("greenhouse", re.compile(r"https?://([A-Za-z0-9-]+)\.greenhouse\.io", re.I)),
    ("lever", re.compile(r"jobs\.(?:eu\.)?lever\.co/(%s)" % _SLUG, re.I)),
    ("ashby", re.compile(r"jobs\.ashbyhq\.com/((?:%%[0-9A-Fa-f]{2}|[A-Za-z0-9._-])+)")),
    ("workable", re.compile(r"apply\.workable\.com/(%s)" % _SLUG, re.I)),
    ("smartrecruiters", re.compile(r"(?:jobs|careers)\.smartrecruiters\.com/([A-Za-z0-9-]+)")),
]

# junk first-path-segments / reserved subdomains, per platform (lowercased)
STOP = {
    "greenhouse": {"embed", "job_board", "boards", "job-boards", "boards-api",
                   "api", "www", "app", "support", "go", "grnh", "mailer",
                   "jobs", "help", "harvest", "status", "canddi", "developer"},
    "lever": {"api", "www"},
    "ashby": {"api", "www"},
    "workable": {"j", "api", "www", "backend"},
    "smartrecruiters": {"oneclick-ui", "api", "www", "sr"},
}
# platforms whose tokens are case-insensitive -> normalize to lowercase
LOWERCASE = {"greenhouse", "lever", "workable"}
VALID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$")


def extract_candidates(text: str) -> set[tuple[str, str, str]]:
    """Return {(platform, slug, example_url)} found in text."""
    out: set[tuple[str, str, str]] = set()
    seen: set[tuple[str, str]] = set()
    for platform, pat in PATTERNS:
        for m in pat.finditer(text):
            slug = unquote(m.group(1)).strip(".-_")
            if platform in LOWERCASE:
                slug = slug.lower()
            if slug.lower() in STOP[platform] or not VALID.match(slug):
                continue
            key = (platform, slug)
            if key in seen:
                continue
            seen.add(key)
            url = m.group(0)
            if not url.startswith("http"):
                url = "https://" + url
            out.add((platform, slug, url))
    return out


# --- sources ------------------------------------------------------------

def _get(client: httpx.Client, urls: list[str]) -> tuple[str, httpx.Response]:
    """Try each URL (branch fallbacks), return (url, response) of first 200."""
    last = None
    for url in urls:
        r = client.get(url)
        if r.status_code == 200:
            return url, r
        last = r
    raise RuntimeError(f"all URLs failed, last: {last.request.url} -> {last.status_code}")


def src_hww(client):
    url, r = _get(client, [
        "https://raw.githubusercontent.com/poteto/hiring-without-whiteboards/main/README.md",
        "https://raw.githubusercontent.com/poteto/hiring-without-whiteboards/master/README.md",
    ])
    return url, [r.text]


def src_remoteintech(client):
    # career URLs live across hundreds of company-profiles/*.md: one tarball
    # download beats per-file raw fetches.
    url, r = _get(client, [
        "https://codeload.github.com/remoteintech/remote-jobs/tar.gz/HEAD",
    ])
    texts = []
    with tarfile.open(fileobj=io.BytesIO(r.content), mode="r:gz") as tf:
        for m in tf.getmembers():
            if m.isfile() and m.name.endswith(".md"):
                texts.append(tf.extractfile(m).read().decode("utf-8", "replace"))
    return url, texts


def _simplify(client, repo):
    url, r = _get(client, [
        f"https://raw.githubusercontent.com/SimplifyJobs/{repo}/dev/.github/scripts/listings.json",
        f"https://raw.githubusercontent.com/SimplifyJobs/{repo}/main/.github/scripts/listings.json",
    ])
    return url, [r.text]


def src_simplify(client):
    urls, texts = [], []
    for repo in ("Summer2027-Internships", "Summer2026-Internships", "New-Grad-Positions"):
        try:
            u, t = _simplify(client, repo)
            urls.append(u)
            texts.extend(t)
        except RuntimeError as e:
            print(f"  simplify/{repo}: {e}", file=sys.stderr)
    return "; ".join(urls), texts


def src_yc(client):
    # yc-oss/api is name/website/YC-page metadata; harvest whatever ATS URLs
    # happen to appear in the JSON text, never fetch company websites.
    url, r = _get(client, [
        "https://raw.githubusercontent.com/yc-oss/api/main/companies/all.json",
        "https://raw.githubusercontent.com/yc-oss/api/master/companies/all.json",
    ])
    return url, [r.text]


def src_easyapplication(client):
    # j-delaney/easy-application: curated list of companies with
    # one-page (mostly Lever/Greenhouse) applications.
    url, r = _get(client, [
        "https://raw.githubusercontent.com/j-delaney/easy-application/master/README.md",
        "https://raw.githubusercontent.com/j-delaney/easy-application/main/README.md",
    ])
    return url, [r.text]


def src_morethanfaang(client):
    # Kaustubh-Natuskar/moreThanFAANGM: large list of company career pages.
    url, r = _get(client, [
        "https://raw.githubusercontent.com/Kaustubh-Natuskar/moreThanFAANGM/master/README.md",
        "https://raw.githubusercontent.com/Kaustubh-Natuskar/moreThanFAANGM/main/README.md",
    ])
    return url, [r.text]


SOURCES = {
    "hww": src_hww,
    "remoteintech": src_remoteintech,
    "simplify": src_simplify,
    "yc": src_yc,
    "easyapplication": src_easyapplication,
    "morethanfaang": src_morethanfaang,
}

# --- output -------------------------------------------------------------

def load_existing(out_dir: Path) -> set[tuple[str, str]]:
    existing = set()
    for f in out_dir.glob("candidates-*.jsonl"):
        for line in f.read_text().splitlines():
            try:
                d = json.loads(line)
                existing.add((d["platform"], d["slug"]))
            except (json.JSONDecodeError, KeyError):
                continue
    return existing


def append_candidates(cands, out_dir: Path, existing) -> dict[str, int]:
    out_dir.mkdir(parents=True, exist_ok=True)
    written = defaultdict(int)
    handles = {}
    try:
        for platform, slug, url in sorted(cands):
            if (platform, slug) in existing:
                continue
            existing.add((platform, slug))
            if platform not in handles:
                handles[platform] = open(out_dir / f"candidates-{platform}.jsonl", "a")
            handles[platform].write(json.dumps(
                {"platform": platform, "slug": slug, "source": "seedlist", "url": url}) + "\n")
            written[platform] += 1
    finally:
        for h in handles.values():
            h.close()
    return dict(written)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--sources", default=",".join(SOURCES),
                    help="comma-separated subset of: " + ",".join(SOURCES))
    ap.add_argument("--out", default=str(DEFAULT_OUT), type=Path)
    args = ap.parse_args(argv)

    names = [s.strip() for s in args.sources.split(",") if s.strip()]
    unknown = [n for n in names if n not in SOURCES]
    if unknown:
        ap.error(f"unknown sources: {unknown}; choose from {list(SOURCES)}")

    existing = load_existing(args.out)
    totals = defaultdict(int)
    with httpx.Client(headers={"User-Agent": USER_AGENT},
                      follow_redirects=True, timeout=60) as client:
        for name in names:
            try:
                src_url, texts = SOURCES[name](client)
            except Exception as e:  # a dead source shouldn't kill the run
                print(f"[{name}] FAILED: {e}", file=sys.stderr)
                continue
            cands = set()
            for t in texts:
                cands |= extract_candidates(t)
            written = append_candidates(cands, args.out, existing)
            per = {p: sum(1 for c in cands if c[0] == p) for p in sorted({c[0] for c in cands})}
            print(f"[{name}] {src_url}")
            print(f"  found: {per or 0}  new written: {written or 0}")
            for p, n in written.items():
                totals[p] += n
    print(f"TOTAL new candidates: {dict(totals)} ({sum(totals.values())})")


if __name__ == "__main__":
    main()
