#!/usr/bin/env python3
"""Politely probe seed-list candidates (output of seed_lists.py) with one cheap
request each, and classify them: live / empty / dead / error.

Reuses probe_boards.py (user agent, India regex, recruitee/RSS/XML parsers).
Appends one JSON line per probed board to <dir>/probed-py.jsonl; a restart skips
every board already classified live/empty/dead (errors are retried once more).

Politeness: <=4 concurrent requests per registrable host, a global --rps cap,
jittered starts, 429/503 honour Retry-After (clamped) with backoff, and a host
that keeps answering 403/429 is dropped (its boards stay un-probed, written to
<dir>/blocked-py.json).

Usage: python3 scripts/probe_seeds.py --dir DIR [--ats a,b] [--rps 6] [--limit N]
"""
import argparse
import asyncio
import json
import random
import re
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))
from probe_boards import (INDIA_RE, USER_AGENT, parse_recruitee,  # noqa: E402
                          parse_text_response)

PER_HOST = 4
BLOCK_AFTER = 12        # consecutive 403/429 (after retries) before a host is dropped
MAX_RETRIES = 3
RETRY_AFTER_CAP = 120.0
SUPPORTED = ("greenhouse", "lever", "ashby", "smartrecruiters", "workable",
             "recruitee", "teamtailor", "personio", "softgarden", "workday", "taleo")
SLUG_OK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,80}$")
LABEL_OK = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


def india(loc):
    return 1 if INDIA_RE.search(loc or "") else 0


def titles_stat(titles):
    c = Counter(t.strip().lower() for t in titles if t)
    top, n = (c.most_common(1) or [("", 0)])[0]
    return {"top_title": top[:80], "top_n": n, "distinct": len(c)}


# ----------------------------------------------------------------- requests --
# Each builder returns (method, url, json_body|None, text?) and each parser
# turns the 200 body into (jobs, india, name, titles). A ValueError from a
# parser means "200 but not a board" -> dead.

def build(rec):
    ats, slug = rec["ats"], rec["slug"]
    if ats in ("greenhouse", "lever", "ashby", "smartrecruiters", "workable"):
        if not SLUG_OK.match(slug):
            return None
        s = quote(slug, safe="")
        if ats == "greenhouse":
            return "GET", f"https://boards-api.greenhouse.io/v1/boards/{s}/jobs", None
        if ats == "lever":
            host = "api.eu.lever.co" if ".eu.lever.co" in rec["url"] else "api.lever.co"
            return "GET", f"https://{host}/v0/postings/{s}?mode=json", None
        if ats == "ashby":
            return "GET", f"https://api.ashbyhq.com/posting-api/job-board/{s}", None
        if ats == "smartrecruiters":
            return "GET", f"https://api.smartrecruiters.com/v1/companies/{s}/postings?limit=100", None
        return "GET", f"https://apply.workable.com/api/v1/widget/accounts/{s}?details=false", None
    if ats in ("recruitee", "teamtailor", "personio", "softgarden"):
        label = slug.lower()
        if not LABEL_OK.match(label):
            return None
        if ats == "recruitee":
            return "GET", f"https://{label}.recruitee.com/api/offers/", None
        if ats == "teamtailor":
            return "GET", f"https://{label}.teamtailor.com/jobs.rss", None
        if ats == "personio":
            tld = "de" if ".jobs.personio.de" in rec["url"] else "com"
            return "GET", f"https://{label}.jobs.personio.{tld}/xml", None
        return "GET", f"https://{label}.softgarden.io/de/widgets/jobs", None
    if ats == "taleo":  # Taleo Business Edition: the first results page (it redirects once, same host)
        u = urlsplit(rec["url"])
        if u.scheme != "https" or not re.match(r"^[a-z0-9-]+\.tbe\.taleo\.net$", u.hostname or ""):
            return None
        return "GET", rec["url"], None
    if ats == "workday":
        t, wd, site = (rec["key"].split("|") + ["", ""])[:3]
        m = re.search(r"//([\w-]+)\.(wd\d+)\.myworkdayjobs\.com/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)", rec["url"])
        if m:
            t, wd, site = m.groups()
        if not (LABEL_OK.match(t.lower()) and re.match(r"^wd\d+$", wd) and re.match(r"^[\w.~%-]+$", site)):
            return None
        return ("POST", f"https://{t}.{wd}.myworkdayjobs.com/wday/cxs/{t}/{site}/jobs",
                {"appliedFacets": {}, "limit": 1, "offset": 0, "searchText": ""})
    return None


def parse(rec, body):
    """-> dict(jobs, india, name, **titles_stat). Raises ValueError if not a board."""
    ats = rec["ats"]
    if ats == "greenhouse":
        jobs = body.get("jobs") if isinstance(body, dict) else None
        if not isinstance(jobs, list):
            raise ValueError("no jobs[]")
        return {"jobs": len(jobs), "india": sum(india((j.get("location") or {}).get("name")) for j in jobs),
                "name": None, **titles_stat(j.get("title") for j in jobs)}
    if ats == "lever":
        if not isinstance(body, list):
            raise ValueError("not a list")
        def loc(p):
            c = p.get("categories") or {}
            return " ".join([c.get("location") or ""] + list(c.get("allLocations") or []))
        return {"jobs": len(body), "india": sum(india(loc(p)) for p in body),
                "name": None, **titles_stat(p.get("text") for p in body)}
    if ats == "ashby":
        jobs = body.get("jobs") if isinstance(body, dict) else None
        if not isinstance(jobs, list):
            raise ValueError("no jobs[]")
        jobs = [j for j in jobs if j.get("isListed") is not False]  # unlisted jobs must not count
        def loc(j):
            return " ".join([j.get("location") or ""] + [s.get("location", "") if isinstance(s, dict) else str(s)
                                                       for s in j.get("secondaryLocations") or []])
        return {"jobs": len(jobs), "india": sum(india(loc(j)) for j in jobs),
                "name": None, **titles_stat(j.get("title") for j in jobs)}
    if ats == "smartrecruiters":
        total = body.get("totalFound") if isinstance(body, dict) else None
        if not isinstance(total, int):
            raise ValueError("no totalFound")
        items = body.get("content") or []
        name = ((items[0].get("company") or {}).get("name")) if items else None
        # India is filled by a second, filtered request (see probe_one)
        return {"jobs": total, "india": None, "name": name,
                **titles_stat(i.get("name") for i in items)}
    if ats == "workable":
        jobs = body.get("jobs") if isinstance(body, dict) else None
        if not isinstance(jobs, list):
            raise ValueError("no jobs[]")
        def loc(j):
            return " ".join(str(j.get(k) or "") for k in ("city", "state", "country"))
        return {"jobs": len(jobs), "india": sum(india(loc(j)) for j in jobs),
                "name": body.get("name"), **titles_stat(j.get("title") for j in jobs)}
    if ats == "recruitee":
        r = parse_recruitee(body, rec["slug"])
        return {"jobs": r["jobs"], "india": r["india"], "name": r["name"],
                "top_title": "", "top_n": 0, "distinct": 0, "sample": r["title"]}
    if ats == "taleo":
        if "Career Center" not in body and "tbe.taleo" not in body:
            raise ValueError("not a taleo TBE page")
        rids = set(re.findall(r"viewRequisition\?[^\"'\s]*?rid=(\d+)", body))
        return {"jobs": len(rids), "india": 0,  # TBE rows carry no parsed location; not counted
                "name": None, "top_title": "", "top_n": 0, "distinct": 0, "capped": True}
    if ats == "workday":
        total = body.get("total") if isinstance(body, dict) else None
        if not isinstance(total, int) or not isinstance(body.get("jobPostings"), list):
            raise ValueError("no total/jobPostings")
        return {"jobs": total, "india": None, "name": None,
                "top_title": "", "top_n": 0, "distinct": 0}
    r = parse_text_response(ats if ats != "personio" else "personio_com", body)
    return {"jobs": r["jobs"], "india": r["india"], "name": r["name"],
            "top_title": "", "top_n": 0, "distinct": 0, "sample": r["title"]}


# ------------------------------------------------------------------- prober --

def group(host):
    return ".".join(host.split(".")[-2:])


class Prober:
    def __init__(self, out, rps):
        self.out, self.interval = out, 1.0 / rps
        self.next_slot = 0.0
        self.sems, self.consec, self.blocked = {}, Counter(), {}
        self.stats, self.t0, self.total = Counter(), time.monotonic(), 0
        self.pace_lock = asyncio.Lock()
        self.write_lock = asyncio.Lock()

    async def pace(self):
        async with self.pace_lock:
            now = time.monotonic()
            self.next_slot = max(self.next_slot + self.interval, now)
            wait = self.next_slot - now
        if wait > 0:
            await asyncio.sleep(wait)
        await asyncio.sleep(random.uniform(0.02, 0.12))

    async def request(self, client, method, url, body, want_text, follow=False):
        """-> (status, parsed|None). Retries 429/5xx honouring Retry-After."""
        g = group(urlsplit(url).hostname)
        backoff = 2.0
        for attempt in range(MAX_RETRIES + 1):
            await self.pace()
            resp = await client.request(method, url, json=body, timeout=30, follow_redirects=follow)
            if follow and group(urlsplit(str(resp.url)).hostname) != g:
                return 404, None  # a redirect that left the host is not a board
            st = resp.status_code
            if st in (403, 429):
                self.consec[g] += 1
                if self.consec[g] >= BLOCK_AFTER:
                    self.blocked[g] = {"status": st, "at": datetime.now(timezone.utc).isoformat()}
                    print(f"[blocked] {g} kept answering {st}; dropping its remaining boards", file=sys.stderr)
                    return st, None
            else:
                self.consec[g] = 0
            if st == 429 or st >= 500:
                if attempt == MAX_RETRIES:
                    return st, None
                ra = resp.headers.get("retry-after", "")
                wait = min(float(ra), RETRY_AFTER_CAP) if ra.replace(".", "", 1).isdigit() else backoff
                await asyncio.sleep(wait * random.uniform(1.0, 1.3))
                backoff *= 2
                continue
            if st != 200:
                return st, None
            if want_text:
                return 200, resp.text
            try:
                return 200, resp.json()
            except ValueError:
                return 200, None
        return None, None

    async def probe_one(self, client, rec):
        req = build(rec)
        out = {"ats": rec["ats"], "key": rec["key"], "slug": rec["slug"], "name": rec["name"] or rec["slug"],
               "status": "error", "jobs": 0, "india": 0, "http": None, "error": None}
        if req is None:
            out.update(status="dead", error="bad_identifier")
        else:
            method, url, body = req
            host = urlsplit(url).hostname
            g = group(host)
            if g in self.blocked:
                self.stats["skipped_blocked"] += 1
                return
            sem = self.sems.setdefault(g, asyncio.Semaphore(PER_HOST))
            try:
                async with sem:
                    text = rec["ats"] in ("teamtailor", "personio", "softgarden", "taleo")
                    st, data = await self.request(client, method, url, body, text, rec["ats"] == "taleo")
                    out["http"] = st
                    if g in self.blocked:
                        self.stats["skipped_blocked"] += 1
                        return  # not written: a rerun retries it
                    if st == 200 and data is not None:
                        try:
                            out.update(parse(rec, data))
                            out["name"] = out.get("name") or rec["name"] or rec["slug"]
                            out["status"] = "live" if out["jobs"] >= 1 else "empty"
                            if rec["ats"] == "smartrecruiters" and out["jobs"] == 0:
                                # SR answers 200/0 for unknown companies too
                                out.update(status="dead", error="sr_zero_indistinguishable")
                            if out["status"] == "live":
                                await self.extras(client, rec, out)
                        except ValueError as e:
                            out.update(status="dead", error=f"parse: {e}")
                    elif st in (404, 410, 400, 422) or (st and 300 <= st < 400):
                        out.update(status="dead", error=str(st))
                    elif st == 200:
                        out.update(status="dead", error="200 not json")
                    else:
                        out["error"] = f"http {st}"
            except (httpx.HTTPError, OSError) as e:
                out["error"] = f"{type(e).__name__}"
        out["ts"] = datetime.now(timezone.utc).isoformat()
        async with self.write_lock:
            with self.out.open("a") as f:
                f.write(json.dumps(out, ensure_ascii=False) + "\n")
        self.stats[out["status"]] += 1
        self.stats["done"] += 1
        if self.stats["done"] % 200 == 0:
            self.progress()

    async def extras(self, client, rec, out):
        """Second request, live boards only: display name / India count."""
        ats, s = rec["ats"], quote(rec["slug"], safe="")
        try:
            if ats == "greenhouse":
                st, d = await self.request(client, "GET", f"https://boards-api.greenhouse.io/v1/boards/{s}", None, False)
                if st == 200 and isinstance(d, dict) and d.get("name"):
                    out["name"] = d["name"]
            elif ats == "smartrecruiters":
                st, d = await self.request(
                    client, "GET", f"https://api.smartrecruiters.com/v1/companies/{s}/postings?limit=1&country=in", None, False)
                out["india"] = d.get("totalFound", 0) if st == 200 and isinstance(d, dict) else 0
            elif ats == "workday":
                m = re.search(r"//([\w-]+)\.(wd\d+)\.myworkdayjobs\.com/(?:[a-z]{2}-[A-Z]{2}/)?([^/?#]+)", rec["url"])
                t, wd, site = m.groups()
                st, d = await self.request(
                    client, "POST", f"https://{t}.{wd}.myworkdayjobs.com/wday/cxs/{t}/{site}/jobs",
                    {"appliedFacets": {}, "limit": 1, "offset": 0, "searchText": "India"}, False)
                # rough: free-text hits for "India" (location or body text)
                out["india"] = d.get("total", 0) if st == 200 and isinstance(d, dict) else 0
        except (httpx.HTTPError, OSError):
            pass

    def progress(self):
        s, el = self.stats, time.monotonic() - self.t0
        rate = s["done"] / el if el else 0
        eta = int((self.total - s["done"]) / rate / 60) if rate else -1
        print(f"[probe] {s['done']}/{self.total} live {s['live']} empty {s['empty']} dead {s['dead']} "
              f"error {s['error']} | {rate:.1f}/s ETA {eta}m", file=sys.stderr, flush=True)


def load_done(path):
    done = set()
    if path.exists():
        for line in path.read_text().splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("status") in ("live", "empty", "dead"):
                done.add((r["ats"], r["key"]))
    return done


async def run(todo, out, rps, blocked_path):
    p = Prober(out, rps)
    p.total = len(todo)
    sem = asyncio.Semaphore(60)  # in-flight bound, per-host caps do the polite part

    async def one(client, rec):
        async with sem:
            await p.probe_one(client, rec)

    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT}, follow_redirects=False,
                                 limits=httpx.Limits(max_connections=40)) as client:
        await asyncio.gather(*(one(client, r) for r in todo))
    p.progress()
    if p.blocked:
        blocked_path.write_text(json.dumps(p.blocked, indent=1))
    return p


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dir", required=True, help="dir holding candidates.jsonl; probed-py.jsonl goes here")
    ap.add_argument("--ats", default=",".join(SUPPORTED))
    ap.add_argument("--rps", type=float, default=6.0)
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args(argv)
    d = Path(a.dir)
    want = {x.strip() for x in a.ats.split(",")}
    out = d / "probed-py.jsonl"
    done = load_done(out)
    by = {}
    for line in (d / "candidates.jsonl").read_text().splitlines():
        r = json.loads(line)
        if r["ats"] in want and (r["ats"], r["key"]) not in done:
            by.setdefault(r["ats"], []).append(r)
    # round-robin so a partial run leaves every ATS sampled, not one ATS finished
    rows, lists = [], list(by.values())
    while any(lists):
        rows += [l.pop(0) for l in lists if l]
    if a.limit:
        rows = rows[:a.limit]
    print(f"[probe] {len(rows)} to probe, {len(done)} already done, rps {a.rps}", file=sys.stderr)
    asyncio.run(run(rows, out, a.rps, d / "blocked-py.json"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
