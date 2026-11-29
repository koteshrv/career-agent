#!/usr/bin/env python3
"""
Daily freshness of the fixed company list. Two hosts, joined by a shared disk (fresh/ under FRESH_ROOT):

  Fetch host (no Postgres):     freshness.py pull
      re-pull every board in fresh/boards.json (scripts/pull_listings.py on the shared disk), gate the URLs not in
      fresh/known.tsv, fetch their descriptions (scripts/fetch_jds.py on the shared disk). Writes fresh/<date>/, ends with PULLED.
  API host, on the API's network: freshness.py apply [--apply]
      diff against Postgres, run the safety nets (database/freshness.py), print what closes. DRY RUN unless --apply.
      With --apply: upsert the new jobs, close, reopen, write board state and history, append to known.tsv, and list
      the new jobs in fresh/<date>/enrichment_queue.jsonl (they carry rules-only metadata until then).

  Once, anywhere with the disk: freshness.py init    builds boards.json and known.tsv from the final set.

known.tsv (fingerprint, board, role key) is the job -> board map. Only `apply --apply` writes it.
Writer role: `apply` needs DATABASE_URL of a role with migration 0038's grants: seeder_writer once its password is
fixed, the API's own role (careeragent) until then.
"""
import argparse
import asyncio
import collections
import hashlib
import json
import os
import subprocess
import sys
import zlib
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))

from database import freshness as fr  # noqa: E402
from database.groups import assign_groups, title_key  # noqa: E402
from database.job_flags import job_flags  # noqa: E402

CLAUDE = Path(os.environ.get("FRESH_ROOT", "/mnt/wd-4tb/claude"))
FRESH = CLAUDE / "fresh"
ADDITIONS = CLAUDE / "additions"
# Job-board pages (a VC feed's apply link that points at a board): blocked from VPN/datacenter IPs, readable from a home IP. They are not
# fetched in the VPN lanes; the split writes them to work/new-home.jsonl for a slow lane on the host's own IP (pull --shard home).
# Also the SuccessFactors boards behind a Cloudflare that 403s VPN exits but answers the host IP (Mahindra & Mahindra, Orica: 200 from the host, checked 2026-11-11).
HOME_HOSTS = ("linkedin.com", "indeed.com", "instahyre.com", "glassdoor.com", "glassdoor.co.in", "naukri.com", "mahindracareers.com", "careers.orica.com")
RETRY_STATUS = ("blocked", "uncertain", "error", "throttled")  # as fetch_jds: left out of known.tsv, tried tomorrow
# As push_final.py: rules that keep a job for a region or time zone rather than an Indian place.
# Boards whose listing names the real employer (the VC portfolio boards): jobs.company is the employer, the board stays in
# company_raw / known.tsv (closure is per board). pull_listings overwrites `company` with the board name; the provider's
# `employer` field survives in the result's `listing`.
EMPLOYER_PROVIDERS = ("getro", "consider")
REGION_RULES = {"india_region", "remote_open", "remote_open_jd", "remote_company_in_india", "ist_timezone"}
SOURCES = {"himalayas.app": "himalayas", "weworkremotely.com": "weworkremotely", "remotive.com": "remotive",
           "www.workatastartup.com": "workatastartup"}
HIDDEN_ORDER = (("scam_risk", "scam"), ("staffing", "staffing"), ("test_or_junk", "junk"), ("evergreen_risk", "ghost"))


def stream(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                yield json.loads(line)
            except ValueError:  # a half-written line
                continue


def read_json(path, default):
    return json.loads(Path(path).read_text(encoding="utf-8")) if Path(path).exists() else default


def role_key(title):
    return hashlib.md5(title_key(title).encode()).hexdigest()[:12]


def read_known(path):
    known, roles = {}, {}
    if Path(path).exists():
        for line in open(path, encoding="utf-8"):
            parts = line.rstrip("\n").split("\t")
            if len(parts) == 3:  # a line cut short by a power cut is dropped: that job is re-fetched, no harm
                known[parts[0]], roles[parts[0]] = parts[1], parts[2]
    return known, roles


def known_line(fp, board, title):
    return f"{fp}\t{board.replace(chr(9), ' ')}\t{role_key(title)}\n"


# ---- init ------------------------------------------------------------------------------------------------------

def board_entries():
    """Every board definition we have, first wins: the three provider lists, then the additions."""
    out = {}

    def add(e, enumerated=False):
        if not isinstance(e, dict) or not e.get("provider"):
            return
        name = e.get("company") or e.get("name")
        if name and name not in out:
            out[name] = dict(e, company=name, **({"tier": "enumerated", "skip_jd_fetch": True} if enumerated else {}))

    for f, enumerated in (("providers.json", False), ("providers-enumerated.json", True), ("providers-seeded.json", True)):
        for e in read_json(REPO / f, []):
            add(e, enumerated)
    for f in sorted(ADDITIONS.glob("*.json")):
        data = read_json(f, [])
        for e in data if isinstance(data, list) else []:
            add(e)
    return out


def init():
    final, yc = CLAUDE / "jd-pull/final/jobs.jsonl", CLAUDE / "yc/jobs.jsonl"
    FRESH.mkdir(parents=True, exist_ok=True)
    wanted, n = collections.Counter(), 0
    tmp = FRESH / "known.tsv.tmp"
    with open(tmp, "w", encoding="utf-8") as out:
        for r in stream(final):
            board = r.get("company_raw") or r.get("company") or ""
            out.write(known_line(r["fingerprint"], board, r.get("title")))
            n += 1
            if r.get("final") == "keep" and not str(r.get("status", "")).startswith("expired"):
                wanted[board] += 1
        if yc.exists():  # never pulled here, so never closed here
            for r in stream(yc):
                out.write(known_line(r["fingerprint"], "waas", r.get("title")))
    tmp.replace(FRESH / "known.tsv")
    entries = board_entries()
    boards = [entries[b] for b in sorted(wanted) if b in entries]
    missing = {b: c for b, c in wanted.items() if b not in entries}
    (FRESH / "boards.json").write_text(json.dumps(boards, ensure_ascii=False), encoding="utf-8")
    (FRESH / "boards_missing.json").write_text(json.dumps(missing, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"known {n}; boards {len(boards)} ({sum(wanted[e['company']] for e in boards)} jobs); "
          f"no board definition: {len(missing)} ({sum(missing.values())} jobs, never closed: boards_missing.json)")


# ---- pull (VPN container) --------------------------------------------------------------------------------------

def _new_rows(listings, known, presence):
    """Today's URLs not in known.tsv (first one wins), as (row, gate decision, rule, company_has_india, company_india_only)."""
    from database.geo import india_gate_rule
    seen = set(known)
    for r in stream(listings) if listings.exists() else ():
        fp = r["fingerprint"]
        if fp in seen:
            continue
        seen.add(fp)
        has, only = presence[r["company"]]
        d, rule = india_gate_rule(r.get("location"), company_has_india=has, company_india_only=only)
        yield r, d, rule, has, only


def _inline_ok(r):
    """As fetch_jds.one: the listing's own text is a usable, uncut description, so no page fetch is needed."""
    from fetcher.jd_fetcher import clean_jd_text, html_fragment_to_text
    from fetcher.jd_quality import CAP, assess
    card = html_fragment_to_text(r["description"]) if r.get("description") else ""
    text = clean_jd_text(card, r["title"], r["company"]) or ""
    return assess(text, r["title"], r["company"])["ok"] and not CAP - 10 <= len(card) <= CAP


def pick_global(day, listings, known, presence):
    """
    SEEDER_GLOBAL=1: the jobs the India gate would drop are ingested too, bounded per run. Returns {fingerprint: inline}.
    At most SEEDER_GLOBAL_MAX_NEW (default 50000) rows, of which at most SEEDER_GLOBAL_MAX_FETCH (default 8000) need a
    description-page fetch (the rest carry a usable description in the listing). Inline rows come first (free); each
    group is ranked by crc32(run folder + fingerprint), so every run takes another slice and a retry of the same run
    takes the same one. Rows left out are not in known.tsv: tomorrow's run sees them as new again.
    """
    max_new = int(os.environ.get("SEEDER_GLOBAL_MAX_NEW", "50000"))
    max_fetch = int(os.environ.get("SEEDER_GLOBAL_MAX_FETCH", "8000"))
    inline, fetch = [], []
    for r, d, _, has, _ in _new_rows(listings, known, presence):
        if d == "drop" or (d == "need_jd" and not has):
            # a cheap length test first: most listings have no description at all, and assess() is the slow part
            ok = len(r.get("description") or "") >= 200 and _inline_ok(r)
            (inline if ok else fetch).append((zlib.crc32(f"{day.name}:{r['fingerprint']}".encode()), r["fingerprint"]))
    inline.sort()
    fetch.sort()
    chosen = {fp: True for _, fp in inline[:max_new]}
    chosen.update({fp: False for _, fp in fetch[:max(0, min(max_fetch, max_new - len(chosen)))]})
    return chosen


def build_work(day, known):
    """The gate over today's URLs not in known.tsv; rows as fetch_jds' work files. Returns the counts."""
    from database.geo import company_presence
    locs = collections.defaultdict(collections.Counter)
    listings = day / "listings.jsonl"
    for r in stream(listings) if listings.exists() else ():
        locs[r["company"]][r.get("location")] += 1
    presence = {c: company_presence(cnt.items()) for c, cnt in locs.items()}
    (day / "work").mkdir(parents=True, exist_ok=True)
    counts = collections.Counter()
    chosen = pick_global(day, listings, known, presence) if os.environ.get("SEEDER_GLOBAL") == "1" else {}
    with open(day / "work" / "new.jsonl", "w", encoding="utf-8") as out:
        for r, d, rule, has, only in _new_rows(listings, known, presence):
            if d == "drop" or (d == "need_jd" and not has):
                if r["fingerprint"] not in chosen:
                    counts["gate_drop"] += 1  # re-gated tomorrow, cheaply: foreign URLs do not grow known.tsv
                    continue
                inline = chosen[r["fingerprint"]]
                # _india False marks a foreign job: enrich_new.py gives it rules-only metadata (no Gemini) except for a sample
                row = dict(r, _gate="keep", _rule="worldwide", _has=has, _only=only, _india=False, **({"no_fetch": True} if inline else {}))
                counts["global_inline" if inline else "global_fetch"] += 1
            else:
                row = dict(r, _gate=d, _rule=rule, _has=has, _only=only)
            out.write(json.dumps(row, ensure_ascii=False) + "\n")
            counts["to_fetch"] += 1
    return counts


def day_dir(args):
    """fresh/<date>, or fresh/<date>-<run> when several runs share a calendar day (the run label is only a folder name)."""
    return FRESH / (args.date + ("-" + args.run if getattr(args, "run", "") else ""))


def pull(args):
    day = day_dir(args)
    day.mkdir(parents=True, exist_ok=True)
    if args.finish:
        home = day / "work" / "new-home.jsonl"
        if home.exists() and home.stat().st_size:  # nothing else ran the home lane: this step runs on the host's own IP (no VPN), so do it here
            try:
                _fetch(day, args, "new-home")
            except Exception as e:  # a failing home lane must not stop the run; its rows stay retryable
                print(f"home lane failed: {e!r}", flush=True)
        (day / "PULLED").write_text((day / "work" / "counts.json").read_text(encoding="utf-8"), encoding="utf-8")
        return
    if args.shard:  # one slice of the descriptions, from the work/new-s<i>.jsonl that --split wrote (this may run on another host)
        _fetch(day, args, "new-home" if args.shard == "home" else slice_tag(args.round, int(args.shard)))
        return
    if args.split and args.round > 1:
        return split_retry(day, args)
    tool = CLAUDE / "scripts"
    env = dict(os.environ, PULL_OUT=str(day), SEEDER_DIR=str(REPO))
    for _ in range(0 if args.skip_listings else 2):  # boards that errored get a second try; pull_listings skips the ones done
        subprocess.run([sys.executable, str(tool / "pull_listings.py"), "--entries", str(FRESH / "boards.json"),
                        "--workers", str(args.workers)], env=env, check=True)
    if args.prebuilt:  # a worldwide chunk: work/new.jsonl was written by scripts/global_chunk.py
        counts = {"to_fetch": sum(1 for _ in stream(day / "work" / "new.jsonl"))}
    else:
        known, _ = read_known(FRESH / "known.tsv")
        counts = build_work(day, known)
    print(dict(counts), flush=True)
    if args.split:  # sharded descriptions: one work file per VPN key; rows already fetched (a resumed run) are left out
        n = int(args.split)
        res = read_day(day)[2]
        done = {fp for fp, r in res.items() if str(r.get("status", "")).split(":")[0] not in RETRY_STATUS}
        # A host that has answered with no usable text 10+ times and almost never succeeded is left for the next run (another day, another
        # exit IP): each of its jobs costs ~2 minutes of a worker slot. They stay out of known.tsv, so they are retried.
        tries, wins = collections.Counter(), collections.Counter()
        for r in res.values():
            if not args.dead_since or str(r.get("fetched_at") or "") < args.dead_since:
                continue  # only judge a host by attempts since this time (e.g. after a fetcher fix)
            h = urlsplit(r.get("url") or "").netloc.lower()
            tries[h] += 1
            wins[h] += bool(r.get("markdown"))
        dead = {h for h, n in tries.items() if n >= 10 and wins[h] / n < 0.05}
        if dead:
            print({"skipped_hosts": sorted(dead)}, flush=True)
        w = [float(x) for x in args.weights.split(",")] if args.weights else [1.0] * n  # a slice's share of the rows: more for hosts with spare CPU
        if len(w) != n:
            sys.exit("--weights needs one number per slice")
        cum = [sum(w[:i + 1]) / sum(w) for i in range(n)]
        outs = [open(day / "work" / f"new-s{i}.jsonl", "w", encoding="utf-8") for i in range(n)]
        home = open(day / "work" / "new-home.jsonl", "w", encoding="utf-8")
        for r in stream(day / "work" / "new.jsonl"):
            host = urlsplit(r["url"]).netloc.lower()
            if r["fingerprint"] in done:
                continue
            if host in dead or host.endswith(HOME_HOSTS):  # not for the VPN lanes: the home lane tries them from this host's own IP
                home.write(json.dumps(r, ensure_ascii=False) + "\n")
            else:
                outs[next(i for i, c in enumerate(cum) if (zlib.crc32(r["fingerprint"].encode()) % 10000) / 10000 < c)].write(json.dumps(r, ensure_ascii=False) + "\n")  # per row, so a big host's rows spread over every exit IP
        for o in (*outs, home):
            o.close()
        (day / "work" / "counts.json").write_text(json.dumps(counts), encoding="utf-8")
        print({"to_fetch_now": sum(1 for i in range(n) for _ in stream(day / "work" / f"new-s{i}.jsonl"))}, flush=True)
        return
    _fetch(day, args, "new")
    (day / "PULLED").write_text(json.dumps(counts), encoding="utf-8")


def slice_tag(rnd, i):
    """Round 1 keeps the original names (new-s<i>); a later round writes new-z<round>s<i>, which sorts after them, so its result wins in read_day."""
    return f"new-s{i}" if rnd <= 1 else f"new-z{rnd}s{i}"


def split_retry(day, args):
    """A later round: the rows whose last result is a retryable failure (blocked, uncertain, error, throttled) or that no lane reached
    (deferred behind a tripped host), minus job-board pages (home lane). Each key runs it from another country than the round before."""
    n = int(args.split)
    res = read_day(day)[2]
    w = [float(x) for x in args.weights.split(",")] if args.weights else [1.0] * n
    cum = [sum(w[:i + 1]) / sum(w) for i in range(n)]
    outs = [open(day / "work" / f"{slice_tag(args.round, i)}.jsonl", "w", encoding="utf-8") for i in range(n)]
    total = 0
    for r in stream(day / "work" / "new.jsonl"):
        got = res.get(r["fingerprint"])
        if got is not None and str(got.get("status", "")).split(":")[0] not in RETRY_STATUS:
            continue
        if urlsplit(r["url"]).netloc.lower().endswith(HOME_HOSTS):
            continue
        outs[next(i for i, c in enumerate(cum) if (zlib.crc32(r["fingerprint"].encode()) % 10000) / 10000 < c)].write(json.dumps(r, ensure_ascii=False) + "\n")
        total += 1
    for o in outs:
        o.close()
    print({"to_fetch_now": total, "round": args.round}, flush=True)


def _fetch(day, args, tag):
    tool = CLAUDE / "scripts"
    # fetch_jds puts the shared disk's seeder-code first on the path: pin this checkout's modules before importing it.
    import database.geo  # noqa: F401
    import fetcher.jd_fetcher, fetcher.jd_markdown, fetcher.jd_quality, fetcher.host_limits  # noqa: E401,F401
    sys.path.insert(0, str(tool))
    import fetch_jds
    fetch_jds.GWORK, fetch_jds.GRESULTS = day / "work", day / "results"
    asyncio.run(fetch_jds.fetch(int(tag.rsplit("-s", 1)[1]) if "-s" in tag else 0, args.concurrency, args.host_delay, tag))


# ---- apply (API host) ------------------------------------------------------------------------------------------------

def read_day(day):
    """(board records, {board: fingerprints}, new results). The last record of a board wins (retries append)."""
    boards = {}
    for r in stream(day / "boards.jsonl"):
        boards[r["company"]] = r
    listed = collections.defaultdict(set)
    if (day / "listings.jsonl").exists():
        for r in stream(day / "listings.jsonl"):
            listed[r["company"]].add(r["fingerprint"])
    results = {}
    for f in sorted((day / "results").glob("new*.jsonl")):  # new.jsonl, then the sharded new-s<i>.jsonl (a later record wins)
        for r in stream(f):
            results[r["fingerprint"]] = r
    return boards, dict(listed), results


def epoch_iso(v):
    if isinstance(v, (int, float)) and v > 0:
        return datetime.fromtimestamp(v / 1000 if v > 1e11 else v, tz=timezone.utc).isoformat()
    return v if isinstance(v, str) else None


def extra_meta(r):
    meta = {}
    flags = r.get("flags") or {}
    if flags:
        meta["flags"] = flags
        meta["apply_process"] = flags.get("apply_process") or "unknown"
        # flags are recorded but nothing is hidden: the product shows every job (HIDDEN_ORDER kept for reference)
    src = SOURCES.get(urlsplit(r["url"]).netloc.lower())
    if src:
        meta["source"], meta["source_url"] = src, r["url"]
    if r.get("company_raw"):
        meta["company_raw"] = r["company_raw"]
    return meta


def to_row(r, ai_meta=None):
    """Same shape as push_final.py's rows: the seeder's normaliser; rules-only metadata, or ai_meta under the extra keys."""
    from database.db import _row_for_sync
    usable = bool(r.get("text")) and (r.get("quality") or "ok") == "ok"
    ns = SimpleNamespace(
        id=None, fingerprint=r["fingerprint"], company=r["company"], title=r["title"], url=r["url"],
        location=r.get("location"), ats_provider=r.get("provider"), raw_description=r["text"] if usable else None,
        cleaned_description=None, structured_metadata=json.dumps({**(ai_meta or {}), **extra_meta(r)}), status="fetched", workplace=None,
        date_posted=r.get("date_posted") or epoch_iso((r.get("listing") or {}).get("postedAt")))
    row = _row_for_sync(ns)
    # country_code is where the location says the job is: a posting the India gate kept for its text ("Memphis, TN") is not in India.
    row["group_id"] = r.get("group_id")
    return row


def prepare_new(results, names, staffing):
    """
    Results -> (jobs to insert, every fingerprint settled today). As finalize.py, whose order matters: the group is
    computed on the RAW company, so a new city of an existing job joins its group even when the company was renamed.
    """
    keep, settled = [], {}
    for fp, r in results.items():
        status = str(r.get("status", "")).split(":")[0]
        if status in RETRY_STATUS:
            continue  # ponytail: a host that never answers is retried daily; a tripped host costs 8 requests a day
        settled[fp] = r
        if r.get("final") == "keep" and status != "expired":
            keep.append(r)
    # ponytail: the boilerplate guard and dup_count see today's new jobs only, not the corpus. Same-title boilerplate
    # still groups correctly (the key has the title); the evergreen dup rule waits for the next full finalize.
    assign_groups(keep)
    for r in keep:
        r["flags"] = job_flags(r)
        if r.get("company") in staffing and not r["flags"].get("staffing"):
            r["flags"].update(staffing=True, hidden=True)
            r["flags"]["reasons"]["staffing"] = ["company: staffing agency or job portal (name review)"]
        employer = ((r.get("listing") or {}).get("employer") or "").strip() if r.get("provider") in EMPLOYER_PROVIDERS else ""
        if r.get("company") in names:
            r["company_raw"], r["company"] = r["company"], names[r["company"]]
        elif employer and employer != r.get("company"):
            r["company_raw"], r["company"] = r["company"], employer
    return keep, settled


def apply(args):
    from database import pg
    day = day_dir(args)
    if not (day / "PULLED").exists():
        sys.exit(f"{day}: pull has not finished (no PULLED). Nothing done, nothing closed.")
    if args.apply and (day / "APPLIED").exists() and not args.force:
        sys.exit(f"{day}: already applied. A second pass would count the same run twice in the nets; --force overrides.")
    boards, listed, results = read_day(day)
    flushed = flushed_set(day)  # already in Postgres, the queue and known.tsv (see flush)
    known, roles = read_known(FRESH / "known.tsv")
    names = read_json(ADDITIONS / "company_names.json", {})
    staffing = set(read_json(ADDITIONS / "staffing_companies.json", []))
    keep, settled = prepare_new(results, names, staffing)
    conn = pg.connect()
    db, closed_by_us, states = fr.load_db(conn, need_tables=args.apply)
    new_lines = []
    new_by_board = collections.Counter()
    for fp, r in settled.items():
        board = r.get("company_raw") or r["company"]
        known[fp], roles[fp] = board, role_key(r.get("title"))
        if fp not in flushed:
            new_lines.append(known_line(fp, board, r.get("title")))
    for r in keep:
        new_by_board[r.get("company_raw") or r["company"]] += 1
    plan = fr.plan_run(boards, listed, known, db, states, names, datetime.now(timezone.utc), closed_by_us, roles,
                       [r["fingerprint"] for r in keep], args.allow_mass_close, args.release_board)
    report(plan, boards, keep, day, args, conn, flushed)
    if not args.apply:
        print(f"AGE\twould expire {fr.expire_aged(conn, args.age_expire_days, dry_run=True)} aggregator-board jobs dated over {args.age_expire_days} days ago")
        print("DRY RUN: nothing written. Add --apply to do this.")
        return
    rest = [r for r in keep if r["fingerprint"] not in flushed]
    for i in range(0, len(rest), 500):
        pg.upsert_jobs(conn, [to_row(r) for r in rest[i:i + 500]])
    board_fps = collections.defaultdict(list)
    for fp, b in known.items():
        if fp in db:
            board_fps[b].append(fp)
    fr.execute(conn, plan, board_fps, {b: len(s) for b, s in listed.items()}, new_by_board, args.date)
    print(f"AGE\texpired {fr.expire_aged(conn, args.age_expire_days)} aggregator-board jobs dated over {args.age_expire_days} days ago")
    with open(FRESH / "known.tsv", "a", encoding="utf-8") as f:
        f.writelines(new_lines)
    (day / "APPLIED").write_text(datetime.now(timezone.utc).isoformat(), encoding="utf-8")


def flushed_set(day):
    f = day / "flushed.txt"
    return set(f.read_text(encoding="utf-8").split()) if f.exists() else set()


def flush(args):
    """
    Writes the jobs fetched so far to Postgres in batches (--batch, default 100) while the descriptions are still being pulled, so
    embeddings and enrichment start at once instead of after the whole pass: the rows go to the DB, the full result rows to
    enrichment_queue.jsonl (appended; the enrich loop follows it) and the fingerprints to known.tsv and flushed.txt. The final
    `apply` skips what is already here and still does the closes, reopens and per-board accounting. --once = one pass, then exit.
    Prints how many rows it wrote.
    """
    from database import pg
    day = day_dir(args)
    done = flushed_set(day)
    names = read_json(ADDITIONS / "company_names.json", {})
    staffing = set(read_json(ADDITIONS / "staffing_companies.json", []))
    finished = (day / "PULLED").exists()  # last pass: the remainder goes out whatever its size
    results = {}
    for f in sorted((day / "results").glob("new*.jsonl")):
        for r in stream(f):
            results[r["fingerprint"]] = r
    pending = {fp: r for fp, r in results.items() if fp not in done}
    keep, settled = prepare_new(pending, names, staffing)
    if len(settled) < args.batch and not finished:
        print({"flushed": 0, "waiting": len(settled)}, flush=True)
        return
    keep_fps = {r["fingerprint"] for r in keep}
    items = list(settled.items())
    conn = pg.connect()
    wrote = 0
    for i in range(0, len(items), args.batch):
        chunk = items[i:i + args.batch]
        if len(chunk) < args.batch and not finished:
            break  # a part batch waits for the next pass
        rows = [r for fp, r in chunk if fp in keep_fps]
        if rows:
            pg.upsert_jobs(conn, [to_row(r) for r in rows])
            with open(day / "enrichment_queue.jsonl", "a", encoding="utf-8") as q:
                q.writelines(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in rows)
        with open(FRESH / "known.tsv", "a", encoding="utf-8") as k:
            k.writelines(known_line(fp, r.get("company_raw") or r["company"], r.get("title")) for fp, r in chunk)
        with open(day / "flushed.txt", "a", encoding="utf-8") as d:
            d.writelines(fp + "\n" for fp, _ in chunk)
        wrote += len(rows)
    print({"flushed": wrote, "settled": len(items)}, flush=True)


def report(plan, boards, keep, day, args, conn, flushed=frozenset()):
    outcomes = collections.Counter(d.outcome for d in plan.decisions)
    rows = {}
    fps = [fp for fp, _, _ in plan.closes]
    with conn.cursor() as cur:
        for i in range(0, len(fps), fr.BATCH):
            cur.execute("SELECT job_fingerprint, company, title, url FROM jobs WHERE job_fingerprint = ANY(%s)",
                        (fps[i:i + fr.BATCH],))
            rows.update({r[0]: r[1:] for r in cur})
    verb = "CLOSE" if args.apply else "WOULD CLOSE"
    for fp, reason, board in plan.closes:
        _, title, url = rows.get(fp, ("?", "?", "?"))
        print(f"{verb}\t{reason}\t{board}\t{title}\t{url}")
    for d in plan.decisions:
        if d.outcome not in ("clean", "error", "empty"):
            print(f"BOARD\t{d.outcome}\t{d.board}\tlisted {boards[d.board].get('jobs')}")
    summary = {"date": args.date, "dry_run": not args.apply, "boards": len(boards), "outcomes": outcomes,
               "closes": len(fps), "reopen": len(plan.reopen), "new_jobs": len(keep), "reposts": len(plan.reposts),
               "run_brake": plan.run_brake, "held_closes": plan.held_closes, **plan.groups}
    print(json.dumps(summary, default=dict), flush=True)
    name = "report.json" if args.apply else "report-dry.json"
    (day / name).write_text(json.dumps(summary, default=dict), encoding="utf-8")
    if flushed and not args.apply:
        return  # the queue is appended to by flush and apply: a dry run must not touch it
    with open(day / "enrichment_queue.jsonl", "a" if flushed else "w", encoding="utf-8") as f:
        for r in (r for r in keep if r["fingerprint"] not in flushed):
            # the whole result row: scripts/enrich_new.py enriches from it and builds the final row with to_row
            f.write(json.dumps(r, ensure_ascii=False, default=str) + "\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init")
    p = sub.add_parser("pull")
    p.add_argument("--date", default=date.today().isoformat())
    p.add_argument("--run", default="", help="folder suffix when several runs share a day")
    p.add_argument("--skip-listings", action="store_true", help="the listings were pulled elsewhere (sharded): only gate and fetch descriptions")
    p.add_argument("--workers", type=int, default=16)
    p.add_argument("--concurrency", type=int, default=8)
    p.add_argument("--host-delay", type=float, default=1.0)
    p.add_argument("--split", type=int, help="only gate the new URLs and write N work files (work/new-s<i>.jsonl), for N VPN keys")
    p.add_argument("--weights", help="with --split: relative share of each slice, e.g. 2,2,2,3,3")
    p.add_argument("--dead-since", default="", help="with --split: leave hosts that gave no text 10+ times since this ISO time (local, as fetched_at) for the next run")
    p.add_argument("--prebuilt", action="store_true", help="with --split: work/new.jsonl already exists (a worldwide chunk); do not rebuild it from listings")
    p.add_argument("--round", type=int, default=1, help="1 = the first pass; 2+ = a retry of the failures from another country")
    p.add_argument("--shard", help="fetch the descriptions of work/new-s<i>.jsonl only")
    p.add_argument("--finish", action="store_true", help="write PULLED once every shard is done")
    p = sub.add_parser("apply")
    p.add_argument("--date", default=date.today().isoformat())
    p.add_argument("--run", default="", help="folder suffix when several runs share a day")
    p.add_argument("--apply", action="store_true", help="write; without it a dry run that prints what would close")
    p.add_argument("--age-expire-days", type=int, default=fr.AGE_EXPIRE_DAYS, help="close active jobs whose posting date is older (0 = off)")
    p.add_argument("--allow-mass-close", action="store_true", help="override the per-run brake, this run")
    p.add_argument("--release-board", action="append", default=[], help="override the per-board brake for a board")
    p.add_argument("--force", action="store_true", help="apply a day already applied")
    p = sub.add_parser("flush")
    p.add_argument("--date", default=date.today().isoformat())
    p.add_argument("--run", default="", help="folder suffix when several runs share a day")
    p.add_argument("--batch", type=int, default=100, help="rows per write; a smaller remainder waits (until PULLED)")
    a = ap.parse_args()
    {"init": init, "pull": lambda: pull(a), "apply": lambda: apply(a), "flush": lambda: flush(a)}[a.cmd]()


if __name__ == "__main__":
    main()
