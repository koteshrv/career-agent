#!/usr/bin/env python3
"""Probe results -> providers-seeded.json (live boards, junk filtered, by job count).

Reads <dir>/probed-*.jsonl and candidates.jsonl (seed_lists.py / probe_seeds.*),
writes providers-seeded.json next to providers.json, plus <dir>/junk.jsonl (the
flagged live boards with the reason) and <dir>/seeded_summary.json.

Junk heuristics (simple and explainable; flagged boards stay out of the output):
  staffing   name/slug contains staffing, recruit*, consult*, talent solutions, headhunt,
             manpower, placement, "search firm", "hr solutions"
  test_demo  name/slug is test/demo/sandbox/sample/dummy/example/acme style
  mono_title one title is >=80% of a board of >=5 jobs (bulk or agency posting)
  template   the board's most common title is also the most common title of >=5 other
             boards AND is a long (>=6 words) or boilerplate ("general application",
             "talent pool") title, i.e. a copied template job, not a common role name
  placeholder a board of <=2 jobs whose titles are placeholders ("test", "job title", ...)

Usage: python3 -I scripts/emit_seeded.py --dir DIR [--out providers-seeded.json]
"""
import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent

STAFFING = re.compile(r"staffing|recruit|consult|talent\s+solutions|head\s?hunt|manpower|"
                      r"\bplacements?\b|search\s+firm|hr\s+solutions|temp\s+agency", re.I)
TESTDEMO = re.compile(r"^(?:test|demo|sandbox|sample|dummy|example|acme|staging)(?:[\s_-]|$)|\b(?:test|demo)\s+(?:company|account|board|org)\b|"
                      r"\bdo\s*not\s*use\b", re.I)
PLACEHOLDER = re.compile(r"^(?:test|testing|job title|job|position|sample(?: job)?|untitled|new job|demo|"
                         r"example|placeholder|title|tbd)(?:[\s#-]*\d+)?$|lorem ipsum", re.I)
# generic application slots that ATS templates ship with
BOILERPLATE = re.compile(r"general (?:interest )?application|talent (?:pool|community)|open application|"
                         r"spontaneous|initiativbewerbung", re.I)


# probes that read only the first page (ctx.maxPages=1): a count at or above a page is a lower bound
PAGE1_ONLY = {"join_com", "icims", "successfactors", "adp", "moka", "avature", "ukg", "phenom", "eightfold"}


URL_MODULES = {"icims": "icims", "successfactors": "successfactors", "adp": "adp-workforcenow", "moka": "mokahr",
               "avature": "avature", "ukg": "ultipro", "phenom": "phenom", "eightfold": "eightfold"}


def entry(rec):
    """providers-enumerated-shaped entry for a probed record."""
    ats, slug, name = rec["ats"], rec["slug"], rec["name"]
    e = {"company": name}
    low = slug.lower()
    if ats == "greenhouse":
        e.update(provider="greenhouse", api=f"https://boards-api.greenhouse.io/v1/boards/{low}/jobs?content=true")
    elif ats == "lever":
        host = "api.eu.lever.co" if rec.get("eu") else "api.lever.co"
        e.update(provider="lever", api=f"https://{host}/v0/postings/{low}")
    elif ats == "ashby":
        e.update(provider="ashby", url=f"https://jobs.ashbyhq.com/{slug}")
    elif ats == "smartrecruiters":
        e.update(provider="smartrecruiters", url=f"https://careers.smartrecruiters.com/{slug}")
    elif ats == "workable":
        e.update(provider="workable", url=f"https://apply.workable.com/{low}/")
    elif ats in ("recruitee", "teamtailor", "softgarden"):
        e.update(provider=ats, careers_url={
            "recruitee": f"https://{low}.recruitee.com", "teamtailor": f"https://{low}.teamtailor.com",
            "softgarden": f"https://{low}.softgarden.io/de/widgets/jobs"}[ats])
    elif ats == "personio":
        tld = "de" if rec.get("url", "").find(".jobs.personio.de") >= 0 else "com"
        e.update(provider="personio", careers_url=f"https://{low}.jobs.personio.{tld}")
    elif ats == "workday":
        e.update(provider="workday", careers_url=rec["url"])
    elif ats == "join_com":
        e.update(provider="join", careers_url=f"https://join.com/companies/{slug}")
    elif ats == "recruiterbox":
        e.update(provider="trakstar", careers_url=f"https://{low}.hire.trakstar.com/")
    elif ats in URL_MODULES:  # the module derives its API from the careers URL
        e.update(provider=URL_MODULES[ats], careers_url=rec["url"])
    elif ats in ("oracle", "taleo"):  # oracle runs through oraclecloud; TBE has no module (review file only)
        e.update(provider="oraclecloud" if ats == "oracle" else "taleo", careers_url=rec["url"])
    else:
        cu = {"bamboohr": f"https://{low}.bamboohr.com/careers", "breezy": f"https://{low}.breezy.hr/",
              "pinpoint": f"https://{low}.pinpointhq.com/", "rippling": f"https://ats.rippling.com/{slug}/jobs",
              "jazzhr": f"https://{low}.applytojob.com/", "jobvite": f"https://jobs.jobvite.com/{slug}",
              "keka": f"https://{low}.keka.com/careers/", "gem": f"https://jobs.gem.com/{slug}",
              "darwinbox": rec.get("url"), "icims": rec.get("url"),
              "paylocity": f"https://recruiting.paylocity.com/Recruiting/Jobs/All/{slug}"}[ats]
        e.update(provider=ats, careers_url=cu)
    if ats == "darwinbox":
        e["transport"] = "browser"  # Cloudflare refuses plain HTTP; same as the curated darwinbox entries
    e.update(tier="seeded", jobs_found=rec["jobs"], india_jobs=rec.get("india") or 0)
    # workday's CXS search never reports more than 2000 hits, and the join/icims probes read page 1 only
    if rec.get("capped") or (ats == "workday" and rec["jobs"] >= 2000) or (ats in PAGE1_ONLY and rec["jobs"] >= 10):
        e["jobs_lower_bound"] = True
    e["source"] = rec["src"]
    return e


def load(d):
    cands = {}
    for line in (d / "candidates.jsonl").read_text().splitlines():
        r = json.loads(line)
        cands[(r["ats"], r["key"])] = r
    probed = {}
    for f in sorted(d.glob("probed-*.jsonl")):
        for line in f.read_text().splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            probed[(r["ats"], r["key"])] = r  # last record wins
    return cands, probed


def flag(live):
    """-> {(ats,key): reason} for junk boards among live records."""
    reasons = {}
    title = lambda r: (r.get("top_title") or r.get("sample") or "").strip().lower()
    top_by_board = Counter(title(r) for r in live if r.get("top_title") and len(r["top_title"].split()) >= 3)
    for r in live:
        k = (r["ats"], r["key"])
        # URL-keyed ATSs have a URL for a slug ("recruitment.html"): judge those by name only
        label = r["name"] if "/" in r["slug"] else f'{r["name"]} {r["slug"]}'
        if STAFFING.search(label):
            reasons[k] = "staffing"
        elif TESTDEMO.search(r["name"]) or TESTDEMO.search(r["slug"]):
            reasons[k] = "test_demo"
        elif r["jobs"] >= 5 and r.get("top_n", 0) >= 0.8 * min(r["jobs"], 100) and r.get("top_n", 0) >= 5:
            reasons[k] = "mono_title"
        elif (r.get("top_title") and top_by_board.get(r["top_title"], 0) >= 5
              and (len(r["top_title"].split()) >= 6 or BOILERPLATE.search(r["top_title"]))):
            reasons[k] = "template"
        elif r["jobs"] <= 2 and PLACEHOLDER.search(title(r)):
            reasons[k] = "placeholder"
    return reasons


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dir", required=True)
    ap.add_argument("--out", default=str(ROOT / "providers-seeded.json"))
    a = ap.parse_args(argv)
    d = Path(a.dir)
    cands, probed = load(d)

    status = Counter()
    per = {}
    live = []
    for k, r in probed.items():
        status[r["status"]] += 1
        per.setdefault(r["ats"], Counter())[r["status"]] += 1
        if r["status"] == "live":
            c = cands.get(k, {})
            live.append(dict(r, src=c.get("src", []), url=c.get("url", ""), eu=".eu.lever.co" in c.get("url", "")))
    junk = flag(live)

    # a company name must stay unique across every provider file: sightings are
    # recorded per company name, so two boards sharing one would close each other's jobs
    taken = set()
    for fn in ("providers.json", "providers-enumerated.json"):
        for e in json.loads((ROOT / fn).read_text()):
            taken.add((e.get("company") or e.get("name") or "").strip().lower())
    # Oracle: one entry per tenant host (several sites share a host and most of their jobs),
    # and never a host the curated/enumerated files already carry.
    ohosts = set()
    for fn in ("providers.json", "providers-enumerated.json"):
        for e in json.loads((ROOT / fn).read_text()):
            if e.get("provider") == "oraclecloud":
                ohosts |= {urlsplit(v).hostname for v in e.values() if isinstance(v, str) and v.startswith("http")}
    out, kept, review = [], [], []
    for r in sorted(live, key=lambda r: -r["jobs"]):
        if (r["ats"], r["key"]) in junk:
            continue
        if r["ats"] == "oracle":
            host = urlsplit(r["url"]).hostname
            if host in ohosts:
                continue
            ohosts.add(host)
        e = entry(r)
        if r["ats"] == "taleo":
            review.append(e)  # Taleo Business Edition: our taleo module cannot read it
            continue
        if r["ats"] == "oracle":
            e["review"] = "oracle"
        n = e["company"].strip().lower()
        if n in taken:
            e["company"] = f'{e["company"]} ({r["slug"]})'
            n = e["company"].strip().lower()
        while n in taken:
            e["company"] += f" [{r['ats']}]"
            n = e["company"].strip().lower()
        taken.add(n)
        out.append(e)
        kept.append(r)
    dump = lambda rows: "[\n" + ",\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n]\n"  # one entry per line
    Path(a.out).write_text(dump(out))
    Path(a.out).with_name("providers-seeded-review.json").write_text(dump(review))
    with (d / "junk.jsonl").open("w") as f:
        for r in live:
            if (r["ats"], r["key"]) in junk:
                f.write(json.dumps({"ats": r["ats"], "name": r["name"], "slug": r["slug"], "jobs": r["jobs"],
                                    "reason": junk[(r["ats"], r["key"])], "top_title": r.get("top_title") or r.get("sample")},
                                   ensure_ascii=False) + "\n")
    summ = {"probed": len(probed), "status": dict(status), "live": len(live), "junk": len(junk),
            "junk_by_reason": dict(Counter(junk.values())), "kept": len(out),
            "review_taleo_tbe": len(review), "review_oracle": sum(1 for e in out if e.get("review") == "oracle"),
            "kept_jobs": sum(r["jobs"] for r in kept), "kept_india": sum(r.get("india") or 0 for r in kept),
            "per_ats": {k: {"probed": sum(v.values()), **dict(v),
                            "junk": sum(1 for r in live if r["ats"] == k and (r["ats"], r["key"]) in junk),
                            "kept": sum(1 for r in kept if r["ats"] == k),
                            "kept_jobs": sum(r["jobs"] for r in kept if r["ats"] == k),
                            "kept_india": sum(r.get("india") or 0 for r in kept if r["ats"] == k)}
                        for k, v in sorted(per.items())}}
    (d / "seeded_summary.json").write_text(json.dumps(summ, indent=1))
    print(json.dumps({k: v for k, v in summ.items() if k != "per_ats"}))
    print(f"wrote {len(out)} entries to {a.out}")


if __name__ == "__main__":
    sys.exit(main())
