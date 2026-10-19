#!/usr/bin/env python3
"""Turn the open ATS company lists into de-duplicated probe candidates.

Reads (untrusted data, never executed):
  kalil0321/ats-scrapers  ats-companies/*.csv   (MIT)
  Feashliaa/job-board-aggregator  data/*_companies.json   (MIT, now Riley-Dorrington/...)
and writes <out>/candidates.jsonl: one {ats, key, slug, url, name, src} per
board NOT already in providers.json / providers-enumerated.json.

Identity is (ats, key): `key` is the lower-cased tenant slug (or host+path for
ATSs without a per-tenant slug), extracted from the URL the same way for
candidates and for the existing entries, so "Greenhouse boards-api URL" and
"job-boards URL" for one board collide.

Usage: python3 -I scripts/seed_lists.py --kalil DIR --feash DIR --out DIR
"""
import argparse
import csv
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent

# ats -> our provider module id (None = no module). Names are the ATS file stems
# used in kalil's repo; feash uses the same names.
MODULE = {
    "greenhouse": "greenhouse", "lever": "lever", "ashby": "ashby",
    "smartrecruiters": "smartrecruiters", "workable": "workable",
    "recruitee": "recruitee", "teamtailor": "teamtailor", "personio": "personio",
    "softgarden": "softgarden", "bamboohr": "bamboohr", "breezy": "breezy",
    "jazzhr": "jazzhr", "pinpoint": "pinpoint", "rippling": "rippling",
    "jobvite": "jobvite", "keka": "keka", "gem": "gem", "join_com": "join",
    "darwinbox": "darwinbox", "paylocity": "paylocity", "icims": "icims",
    "workday": "workday", "successfactors": "successfactors", "taleo": "taleo",
    "cornerstone": "csod", "eightfold": "eightfold", "avature": "avature",
    "phenom": "phenom", "adp": "adp-workforcenow", "ukg": "ultipro",
    "moka": "mokahr", "oracle": "oraclecloud", "recruiterbox": "trakstar",
    "jobbankca": "jobbankca", "seek": "jobstreet",
}

_S = r"([^/?#\s]+)"
RES = {  # ats -> [regex]; group(1) (and 2,3 for workday) is the key
    "greenhouse": [r"greenhouse\.io/embed/job_board\?(?:[^\s]*&)?for=([\w.-]+)",
                   r"greenhouse\.io/v1/boards/([\w.-]+)", r"greenhouse\.io/([\w.-]+)"],
    "lever": [r"lever\.co/v0/postings/([\w.-]+)", r"lever\.co/([\w.-]+)"],
    "ashby": [r"api\.ashbyhq\.com/posting-api/job-board/" + _S, r"ashbyhq\.com/" + _S],
    "smartrecruiters": [r"smartrecruiters\.com/v1/companies/" + _S, r"smartrecruiters\.com/" + _S],
    "workable": [r"workable\.com/api/v1/widget/accounts/([\w.-]+)", r"apply\.workable\.com/([\w.-]+)"],
    "rippling": [r"ats\.rippling\.com/" + _S],
    "jobvite": [r"jobs\.jobvite\.com/" + _S],
    "gem": [r"jobs\.gem\.com/" + _S],
    "join_com": [r"join\.com/companies/" + _S],
    "paylocity": [r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"],
    "workday": [r"https?://([\w-]+)\.(wd\d+)\.myworkdayjobs\.com/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)"],
    # per-tenant subdomains
    "recruitee": [r"//([\w-]+)\.recruitee\.com"],
    "teamtailor": [r"//([\w-]+)\.teamtailor\.com"],
    "bamboohr": [r"//([\w-]+)\.bamboohr\.com"],
    "breezy": [r"//([\w-]+)\.breezy\.hr"],
    "jazzhr": [r"//([\w-]+)\.applytojob\.com"],
    "pinpoint": [r"//([\w-]+)\.pinpointhq\.com"],
    "keka": [r"//([\w-]+)\.keka\.com"],
    "darwinbox": [r"//([\w-]+)\.darwinbox\.(?:in|com)"],
    "recruiterbox": [r"//([\w-]+)\.(?:recruiterbox\.com|hire\.trakstar\.com)"],
    "personio": [r"//([\w-]+)\.jobs\.personio\.(?:de|com)"],
    "softgarden": [r"//([\w-]+)\.(?:career\.softgarden\.(?:de|io|com)|softgarden\.io)"],
    "icims": [r"//(?:careers-)?([\w-]+)\.icims\.com"],
}
RESERVED = {"www", "app", "api", "jobs", "careers", "apply", "help", "support",
            "embed", "boards", "job-boards", "oneclick-ui", "j", "backend", "static"}
LOWER = {"greenhouse", "lever", "ashby", "smartrecruiters", "workable", "rippling",
         "jobvite", "gem", "join_com", "paylocity", "workday"}  # keys compared lower-cased
KEEP_QUERY = {"taleo", "adp", "cornerstone"}

# Platforms the prober knows how to classify (see probe_seeds.py / .mjs).
PROBED = {"greenhouse", "lever", "ashby", "smartrecruiters", "workable", "recruitee",
          "teamtailor", "personio", "softgarden", "bamboohr", "breezy", "pinpoint",
          "rippling", "jazzhr", "jobvite", "keka", "gem", "join_com", "darwinbox",
          "paylocity", "workday", "recruiterbox"}


def ident(ats, text, raw=False):
    """Canonical key for an ATS board URL/slug, or None. raw=True returns the
    first path/host token with its original case (what the API expects)."""
    text = (text or "").strip()
    if not text:
        return None
    for pat in RES.get(ats, ()):
        m = re.search(pat, text, re.I)
        if not m:
            continue
        parts = [unquote(g) for g in m.groups() if g]
        if parts[0].lower() in RESERVED:
            continue
        return parts[0] if raw else "|".join(parts).lower().strip(".-_ ")
    if ats in RES:
        return None
    u = urlsplit(text if "//" in text else "https://" + text)
    if not u.netloc:
        return None
    k = (u.netloc + u.path).lower().rstrip("/").removeprefix("www.")
    return k + ("?" + u.query.lower() if ats in KEEP_QUERY and u.query else "")


def existing_keys(entries):
    """{(ats, key)} referenced by any string in providers*.json entries."""
    out = set()
    for e in entries:
        for v in e.values():
            if isinstance(v, str) and ("/" in v or "." in v):
                for ats in RES:
                    k = ident(ats, v)
                    if k:
                        out.add((ats, k))
                # non-slug ATSs: only whole-URL match is meaningful
                if v.startswith("http"):
                    for ats in MODULE:
                        if ats not in RES:
                            k = ident(ats, v)
                            if k:
                                out.add((ats, k))
    return out


# ------------------------------------------------------------------ readers --

def read_kalil(d):
    for f in sorted(Path(d).glob("*.csv")):
        ats = f.stem
        with f.open(newline="", encoding="utf-8", errors="replace") as fh:
            rows = list(csv.reader(fh))
        if not rows:
            continue
        head = [h.strip().lower() for h in rows[0]]
        if "url" not in head:  # phenom.csv has no header row
            continue
        ui = head.index("url")
        ni = head.index("name") if "name" in head else 0
        si = head.index("slug") if "slug" in head else None
        for r in rows[1:]:
            if len(r) <= ui:
                continue
            yield ats, r[ni].strip(), (r[si].strip() if si is not None and len(r) > si else ""), r[ui].strip(), "kalil"


def feash_url(ats, item):
    """feash lists hold bare identifiers; rebuild the board URL per ATS."""
    if ats == "paylocity":
        return f"https://recruiting.paylocity.com/Recruiting/Jobs/All/{item['guid']}", item.get("name", ""), item["guid"]
    s = item.strip()
    if ats == "workday":
        t, wd, site = (s.split("|") + ["", "", ""])[:3]
        return f"https://{t}.{wd}.myworkdayjobs.com/{site}", t, s
    host = {"greenhouse": "job-boards.greenhouse.io/{}", "lever": "jobs.lever.co/{}",
            "ashby": "jobs.ashbyhq.com/{}", "bamboohr": "{}.bamboohr.com/careers",
            "icims": "careers-{}.icims.com"}[ats]
    return "https://" + host.format(s), s, s


def read_feash(d):
    for f in sorted(Path(d).glob("*_companies*.json")):
        ats = f.name.split("_companies")[0]
        for item in json.loads(f.read_text(encoding="utf-8")):
            try:
                url, name, slug = feash_url(ats, item)
            except (KeyError, TypeError, ValueError):
                continue
            yield ats, name, slug, url, "feash"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--kalil", required=True)
    ap.add_argument("--feash", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    existing = []
    for fn in ("providers.json", "providers-enumerated.json"):
        existing += json.loads((ROOT / fn).read_text(encoding="utf-8"))
    have = existing_keys(existing)

    raw, bad = Counter(), Counter()
    cands = {}  # (ats, key) -> record
    for ats, name, slug, url, src in list(read_kalil(a.kalil)) + list(read_feash(a.feash)):
        raw[(ats, src)] += 1
        key = ident(ats, url) or ident(ats, slug)
        if not key:
            bad[ats] += 1
            continue
        slug = ident(ats, url, raw=True) or ident(ats, slug, raw=True) or slug or key
        rec = cands.setdefault((ats, key), {"ats": ats, "key": key, "slug": slug,
                                            "url": url, "name": name, "src": []})
        if src not in rec["src"]:
            rec["src"].append(src)
        if not rec["name"] and name:
            rec["name"] = name
    # personio serves one tenant on both TLDs; the probe picks the TLD from the url
    stats = defaultdict(Counter)
    keep = []
    for (ats, key), rec in sorted(cands.items()):
        stats[ats]["unique"] += 1
        if (ats, key) in have:
            stats[ats]["already_have"] += 1
        else:
            stats[ats]["candidates"] += 1
            keep.append(rec)
    (out / "candidates.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in keep))
    summary = {"raw": {f"{k[0]}:{k[1]}": v for k, v in sorted(raw.items())},
               "unparsable": dict(bad),
               "per_ats": {k: dict(v, module=MODULE.get(k), probed=k in PROBED)
                           for k, v in sorted(stats.items())}}
    (out / "prepare_summary.json").write_text(json.dumps(summary, indent=1))
    print(f"{'ats':16}{'raw':>7}{'unique':>8}{'have':>6}{'cand':>7}  module")
    rawc = Counter()
    for (ats, _), v in raw.items():
        rawc[ats] += v
    for ats, s in sorted(stats.items(), key=lambda kv: -kv[1]["candidates"]):
        print(f"{ats:16}{rawc[ats]:>7}{s['unique']:>8}{s['already_have']:>6}{s['candidates']:>7}  {MODULE.get(ats) or '-'}")
    print(f"TOTAL candidates {len(keep)} (unparsable {sum(bad.values())})")


if __name__ == "__main__":
    sys.exit(main())
