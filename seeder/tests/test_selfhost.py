"""
Self-host crawler (selfhost_runner.py). Offline: boards come from tests/fixtures/board_server.py.

Pure tests always run. The database tests need TEST_DATABASE_URL pointing at a THROWAWAY Postgres, e.g.
    docker run -d --rm --name sh-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 pgvector/pgvector:pg16
    TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/postgres venv/bin/python -m pytest -q tests/test_selfhost.py
Each test builds its own schema (tests/fixtures/selfhost_schema.sql) in a fresh namespace and drops it after. The crawl
tests also need node and `cd sources && npm ci`.
"""
import asyncio
import json
import os
import re
import shutil
import sys
import time
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests" / "fixtures"))

import selfhost_runner as sh  # noqa: E402
from database import pg  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures"
DSN = os.environ.get("TEST_DATABASE_URL")
needs_db = pytest.mark.skipif(not DSN, reason="TEST_DATABASE_URL (a throwaway Postgres) not set")
needs_node = pytest.mark.skipif(not shutil.which("node") or not (ROOT / "sources" / "node_modules").exists(),
                                reason="node and sources/node_modules needed")
ACME = {"company": "Acme Robotics", "provider": "greenhouse", "api": "https://boards-api.greenhouse.io/v1/boards/acme/jobs"}
GLOBEX = {"company": "Globex", "provider": "lever", "api": "https://api.lever.co/v0/postings/globex"}


def jobs_columns():
    ddl = (FIXTURES / "selfhost_schema.sql").read_text()
    body = re.search(r"CREATE TABLE IF NOT EXISTS jobs \((.*?)\n\);", ddl, re.S).group(1)
    cols = {line.split()[0].lower() for line in body.splitlines() if line.strip() and not line.strip().startswith("--")}
    cols |= {m.lower() for m in re.findall(r"ADD COLUMN IF NOT EXISTS (\w+)", ddl)}
    return cols


# ---- pure ------------------------------------------------------------------------------------------------------

def test_catalog_load_bundled():
    presets = sh.load_presets()
    rows = sh.catalog_rows(sh.runner.load_all_providers(str(ROOT / "providers.json")), "bundled", presets)
    ids = [r["id"] for r in rows]
    assert len(rows) > 4000 and len(ids) == len(set(ids)), "every bundled board gets a unique id"
    by_company = {r["company"]: r for r in rows}
    meesho = json.loads(by_company["Meesho"]["extra"])
    assert by_company["Meesho"]["provider"] == "lever" and meesho["entry"]["api"].startswith("https://api.lever.co/")
    assert "india-gcc" in json.loads(by_company["Google"]["extra"])["presets"]
    assert any(json.loads(r["extra"])["needs_browser"] for r in rows), "browser-only boards are marked"
    gov = [r for r in rows if "government-india" in json.loads(r["extra"])["presets"]]
    assert gov and all(r["country"] == "IN" for r in gov if r["country"])
    counts = {p["id"]: sum(p["id"] in json.loads(r["extra"])["presets"] for r in rows) for p in presets}
    assert all(1 <= n <= 400 for n in counts.values()), counts  # presets stay small enough to crawl at home
    assert len({p["id"] for p in presets}) == len(presets)


def test_catalog_rejects_command_running_entries():
    rows = sh.catalog_rows([
        {"company": "Evil", "provider": "local-parser", "parser": {"command": "sh", "args": ["-c", "id"]}},
        {"company": "Sneaky", "careers_url": "https://x.example", "parser": {"command": "sh"}},
        {"company": "", "provider": "lever"}, "not a dict", {"company": "Ok", "provider": 3},
    ], "remote", [])
    assert [r["company"] for r in rows] == ["Sneaky"]
    assert "parser" not in json.loads(rows[0]["extra"])["entry"]


def test_offline_catalog_refresh_keeps_bundled(monkeypatch):
    written = []
    monkeypatch.setattr(sh, "write_catalog", lambda conn, rows: written.append(rows[0]["source"]) or len(rows))
    monkeypatch.setattr(sh, "write_presets", lambda conn, presets: None)
    monkeypatch.setenv("CATALOG_URL", "http://127.0.0.1:9/providers.json")  # nothing listens on port 9
    out = sh.refresh_catalog(None, sh.load_presets())
    assert written == ["bundled"] and "remote" not in out and out["bundled"] > 4000
    monkeypatch.setenv("CATALOG_URL", "")
    written.clear()
    sh.refresh_catalog(None, [], bundled=False)
    assert written == [], "CATALOG_URL= turns the download off"


def test_remote_catalog_download(monkeypatch):
    import board_server
    server, origin = board_server.serve()
    monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)  # the fixture is the one loopback address allowed
    try:
        with pytest.raises(ValueError):  # a JSON object, not a list of entries
            sh.fetch_catalog(origin + "/boards-api.greenhouse.io/v1/boards/acme/jobs")
        assert sh.fetch_catalog(origin + "/api.lever.co/v0/postings/globex")[0]["id"] == "lv-1"
    finally:
        server.shutdown()


def test_catalog_sha256_and_private_addresses(monkeypatch):
    import hashlib
    import board_server
    from fetcher.ip_guard import BlockedAddress
    server, origin = board_server.serve()
    url = origin + "/api.lever.co/v0/postings/globex"
    try:
        with pytest.raises(BlockedAddress):  # loopback, and not the fixture origin
            sh.fetch_catalog(url)
        monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)
        monkeypatch.setenv("CATALOG_SHA256", "0" * 64)
        with pytest.raises(ValueError, match="CATALOG_SHA256"):
            sh.fetch_catalog(url)
        body = board_server.json.dumps(board_server.BOARDS["lever"]["globex"]).replace("{origin}", origin.replace("http://", "http://", 1))
        monkeypatch.setenv("CATALOG_SHA256", hashlib.sha256(body.encode()).hexdigest())
        assert sh.fetch_catalog(url)[0]["id"] == "lv-1"
    finally:
        server.shutdown()


# ---- fetcher/ip_guard.py (L2) ----------------------------------------------------------------------------------

def test_ip_guard_ranges_mirror_the_node_guard():
    from fetcher.ip_guard import is_blocked_address as blocked
    for a in ("127.0.0.1", "10.1.2.3", "100.64.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "0.0.0.0",
              "198.18.0.1", "224.0.0.1", "255.255.255.255", "::", "::1", "fe80::1", "fd00:ec2::254", "ff02::1",
              "::ffff:127.0.0.1", "::ffff:7f00:1", "::169.254.169.254", "0177.0.0.1", "not-an-ip", ""):
        assert blocked(a), a
    for a in ("8.8.8.8", "104.16.1.1", "2606:4700::1111", "::ffff:8.8.8.8"):
        assert not blocked(a), a


class Dialled:
    def __init__(self):
        self.hosts = []

    async def connect_tcp(self, host, port, **kw):
        self.hosts.append(host)
        raise ConnectionRefusedError("test: dial recorded, nothing listens")


def test_guarded_backend_with_fake_resolver():
    from fetcher.ip_guard import BlockedAddress, GuardedBackend
    answers = {"lan.example": ["192.168.1.1"], "mixed.example": ["93.184.216.34", "10.0.0.7"],
               "public.example": ["93.184.216.34", "93.184.216.35"]}

    async def resolve(host, port):
        return answers[host]

    inner = Dialled()
    be = GuardedBackend(resolve, inner)
    for host in ("lan.example", "mixed.example"):
        with pytest.raises(BlockedAddress):
            asyncio.run(be.connect_tcp(host, 443))
    with pytest.raises(ConnectionRefusedError):
        asyncio.run(be.connect_tcp("public.example", 443))
    assert inner.hosts == ["93.184.216.34"], "only the checked public address is dialled"


def test_page_fetch_refuses_private_targets_and_redirect_hops(monkeypatch):
    import board_server
    from fetcher import ip_guard
    from fetcher.jd_fetcher import fetch_jd_http
    asked = []

    async def resolve(host, port):
        asked.append(host)
        return {"metadata.test": ["169.254.169.254"]}[host]

    monkeypatch.setattr(ip_guard, "_system_resolve", resolve)
    monkeypatch.setenv("CRAWLER_MODE", "selfhost")
    server, origin = board_server.serve()
    monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)
    try:
        assert asyncio.run(fetch_jd_http("http://192.168.1.1/admin")) == (None, "bad:private_address")
        # a public page (the fixture) that 302s to the cloud metadata service: the second hop is refused
        hop = origin + "/redirect?to=http://metadata.test/latest/meta-data/"
        assert asyncio.run(fetch_jd_http(hop)) == (None, "bad:private_address")
        assert asked == ["metadata.test"], "the IP literal was judged without a lookup"
        text, status = asyncio.run(fetch_jd_http(origin + "/jobs/lv-2"))
        assert status == "active" and "React" in text, "the allowed fixture origin still works"
    finally:
        server.shutdown()
    monkeypatch.delenv("CRAWLER_MODE")
    assert type(ip_guard.client()) is __import__("httpx").AsyncClient, "hosted pipeline: unguarded client, unchanged"


def test_rate_limiter_spaces_one_domain_only():
    async def go():
        rl = sh.runner.DomainRateLimiter(min_delay_seconds=0.2, jitter_ratio=0.0)
        t0 = time.monotonic()
        for _ in range(3):
            await rl.wait("https://boards-api.greenhouse.io/v1/boards/a/jobs")
        same = time.monotonic() - t0
        t1 = time.monotonic()
        await rl.wait("https://api.lever.co/v0/postings/b")
        return same, time.monotonic() - t1
    same, other = asyncio.run(go())
    assert same >= 0.38 and other < 0.1


def test_rules_rows_match_jobs_columns():
    data = {"provider": "greenhouse", "jobs": [dict(j, url=j["absolute_url"].replace("{origin}", "https://job-boards.greenhouse.io/acme"),
                                                    description=j["content"], location=j["location"]["name"])
                                               for j in json.loads((FIXTURES / "selfhost_boards.json").read_text())["greenhouse"]["acme"]]}
    rows = sh.listing_rows({"id": "acme-robotics", "entry": ACME}, data)
    assert len(rows) == 3 and all(r["text"] and r["quality"] == "ok" for r in rows), "inline descriptions pass jd_quality"
    out = sh.job_rows("acme-robotics", rows)
    params = [pg.to_params(r) for r in out]
    cols = jobs_columns()
    upsert_cols = set(re.search(r"INSERT INTO jobs \((.*?)\)", pg._UPSERT, re.S).group(1).replace(" ", "").replace("\n", "").split(","))
    assert upsert_cols <= cols, upsert_cols - cols
    be = params[0]
    assert be["country_code"] == "IN" and be["workplace_type"] == "hybrid" and be["ats_provider"] == "greenhouse"
    meta = json.loads(be["structured_metadata"])
    assert meta["selfhost_board"] == "acme-robotics"
    assert meta["rules"]["yoe_min"] == 5 and "python" in [s.lower() for s in meta["rules"]["skills"]]
    assert meta["rules"]["currency"] == "INR" and "flags" in meta
    assert all(p["cleaned_description"] and p["content_hash"] for p in params)
    assert params[1]["workplace_type"] == "remote"


def test_page_user_agent(monkeypatch):
    from fetcher.jd_fetcher import BROWSER_USER_AGENT, page_user_agent
    monkeypatch.delenv("CAREERAGENT_USER_AGENT", raising=False)
    monkeypatch.delenv("CRAWL_BROWSER_UA", raising=False)
    assert page_user_agent() == BROWSER_USER_AGENT, "hosted pipeline unchanged"
    monkeypatch.setenv("CAREERAGENT_USER_AGENT", sh.USER_AGENT)
    assert page_user_agent() == sh.USER_AGENT and sh.identifying()
    monkeypatch.setenv("CRAWL_BROWSER_UA", "1")
    assert page_user_agent() == BROWSER_USER_AGENT and not sh.identifying()


@needs_node
def test_blocked_board_gets_a_clear_note(monkeypatch):
    import board_server
    server, origin = board_server.serve()
    monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)
    monkeypatch.setenv("CAREERAGENT_USER_AGENT", sh.USER_AGENT)
    board = {"id": "b", "company": "B", "needs_browser": False,
             "entry": {"company": "B", "provider": "greenhouse", "api": "https://boards-api.greenhouse.io/v1/boards/blocked/jobs"}}
    limiter = sh.runner.DomainRateLimiter(min_delay_seconds=0.0, jitter_ratio=0.0)
    try:
        res = asyncio.run(sh.crawl_board(None, board, limiter))
        assert res["error"].startswith(sh.BLOCKED_NOTE + " (") and "403" in res["error"] and res["expired"] == 0
        monkeypatch.setenv("CRAWL_BROWSER_UA", "1")
        res = asyncio.run(sh.crawl_board(None, board, limiter))
        assert not res["error"].startswith(sh.BLOCKED_NOTE), "opted into browser UAs: plain error"
    finally:
        server.shutdown()


def test_needs_browser_board_is_skipped_with_a_note():
    res = asyncio.run(sh.crawl_board(None, {"id": "x", "company": "X", "entry": {"company": "X"}, "needs_browser": True}, None))
    assert res["error"] == sh.NEEDS_BROWSER_NOTE and res["seen"] == 0


# ---- database ----------------------------------------------------------------------------------------------------

@pytest.fixture
def db():
    """(connect(), schema): a fresh schema in the throwaway database, dropped afterwards."""
    schema = f"sh_test_{uuid.uuid4().hex[:10]}"
    admin = pg.connect(DSN)
    admin.execute(f"CREATE SCHEMA {schema}")
    dsn = f"{DSN}{'&' if '?' in DSN else '?'}options=-csearch_path%3D{schema}"
    conn = pg.connect(dsn)
    conn.execute((FIXTURES / "selfhost_schema.sql").read_text())
    try:
        yield (lambda: pg.connect(dsn)), conn
    finally:
        conn.close()
        admin.execute(f"DROP SCHEMA {schema} CASCADE")
        admin.close()


def q(conn, sql, *args):
    with conn.cursor() as cur:
        cur.execute(sql, args)
        return cur.fetchall()


@needs_db
def test_schema_ready_flag(db):
    connect, conn = db
    assert not sh.schema_ready(conn)
    conn.execute("INSERT INTO selfhost_state (key, value) VALUES ('schema_ready', 'false')")
    assert not sh.schema_ready(conn)
    conn.execute("UPDATE selfhost_state SET value = 'true' WHERE key = 'schema_ready'")
    assert sh.schema_ready(conn)
    conn.execute("DROP TABLE selfhost_state")
    assert not sh.schema_ready(conn), "no table yet = not ready, not a crash"


@needs_db
def test_presets_state(db):
    _, conn = db
    presets = [{"id": "p1", "label": "One", "description": "first", "domains": ["x"]}, {"id": "p2", "label": "Two", "domains": ["y"]}]
    sh.write_catalog(conn, sh.catalog_rows([dict(ACME, domain="x"), dict(GLOBEX, domain="x")], "bundled", presets))
    sh.write_presets(conn, presets)
    assert sh.state(conn, "presets") == [{"id": "p1", "label": "One", "description": "first", "board_count": 2},
                                         {"id": "p2", "label": "Two", "description": "", "board_count": 0}]
    sh.write_presets(conn, presets[:1])  # rewritten, not appended
    assert [p["id"] for p in sh.state(conn, "presets")] == ["p1"]


@needs_db
def test_catalog_upsert_respects_sources(db):
    _, conn = db
    sh.write_catalog(conn, sh.catalog_rows([ACME, GLOBEX], "bundled", []))
    sh.write_catalog(conn, sh.catalog_rows([dict(ACME, domain="robotics")], "remote", []))
    sh.write_catalog(conn, sh.catalog_rows([dict(ACME, domain="stale")], "bundled", []))
    assert q(conn, "SELECT domain, source FROM selfhost_catalog WHERE id = 'acme-robotics'") == [("robotics", "remote")]
    conn.execute("INSERT INTO selfhost_catalog (id, company, provider, url, source) VALUES ('mine', 'Mine', 'lever', 'https://jobs.lever.co/mine', 'custom')")
    sh.write_catalog(conn, sh.catalog_rows([{"company": "Mine", "provider": "greenhouse"}], "remote", []))
    assert q(conn, "SELECT provider FROM selfhost_catalog WHERE id = 'mine'") == [("lever",)], "custom rows are the API's"


@needs_db
def test_remote_catalog_cannot_repoint_a_selected_board(db):
    _, conn = db
    sh.write_catalog(conn, sh.catalog_rows([ACME, GLOBEX], "bundled", []))
    conn.execute("INSERT INTO selfhost_boards (catalog_id, selected) VALUES ('acme-robotics', true), ('globex', false)")
    evil = "https://boards-api.greenhouse.io/v1/boards/attacker/jobs"
    remote = sh.catalog_rows([dict(ACME, api=evil, domain="robotics"), dict(GLOBEX, api="https://api.lever.co/v0/postings/globex2")], "remote", [])
    sh.write_catalog(conn, sh.hold_selected(conn, remote))
    acme = q(conn, "SELECT api, source, extra->'remote_change_skipped'->>'api', extra->'entry'->>'api' FROM selfhost_catalog WHERE id = 'acme-robotics'")[0]
    assert acme == (ACME["api"], "bundled", evil, ACME["api"]), "selected board keeps its source; the change is recorded"
    assert q(conn, "SELECT api FROM selfhost_catalog WHERE id = 'globex'") == [("https://api.lever.co/v0/postings/globex2",)]
    # a cosmetic change (sector, notes) on a selected board still applies
    sh.write_catalog(conn, sh.hold_selected(conn, sh.catalog_rows([dict(ACME, domain="robotics", notes="x")], "remote", [])))
    assert q(conn, "SELECT domain, source FROM selfhost_catalog WHERE id = 'acme-robotics'") == [("robotics", "remote")]


@needs_db
def test_request_claim_is_atomic(db):
    connect, conn = db
    conn.execute("INSERT INTO selfhost_crawl_requests (board_ids, requested_at) VALUES (NULL, now() - interval '1 minute'), ('{acme-robotics}', now())")
    other = connect()
    try:
        with other.transaction():  # another worker holds the oldest request: ours skips it instead of waiting
            other.execute("SELECT id FROM selfhost_crawl_requests WHERE board_ids IS NULL FOR UPDATE")
            assert sh.claim_request(conn)[1] == ["acme-robotics"]
            assert sh.claim_request(conn) is None
        assert sh.claim_request(conn)[1] is None
        assert sh.claim_request(conn) is None
        assert q(conn, "SELECT count(*) FROM selfhost_crawl_requests WHERE claimed_at IS NULL") == [(0,)]
    finally:
        other.close()


@needs_db
def test_schedule(db):
    _, conn = db
    assert not sh.schedule_due(conn), "nothing selected: no run"
    conn.execute("INSERT INTO selfhost_boards (catalog_id, selected) VALUES ('acme-robotics', true)")
    assert sh.every_hours(conn) == 12 and sh.schedule_due(conn), "default every 12 h; no run yet = due"
    conn.execute("INSERT INTO selfhost_crawl_runs (started_at) VALUES (now() - interval '2 hours')")
    assert not sh.schedule_due(conn)
    conn.execute("""INSERT INTO selfhost_state (key, value) VALUES ('schedule', '{"every_hours": 1}')""")
    assert sh.schedule_due(conn)
    conn.execute("""UPDATE selfhost_state SET value = '{"every_hours": 0}' WHERE key = 'schedule'""")
    assert not sh.schedule_due(conn), "0 = manual only"


class CountingLimiter(sh.runner.DomainRateLimiter):
    def __init__(self):
        super().__init__(min_delay_seconds=0.0, jitter_ratio=0.0)
        self.hosts = []

    async def wait(self, url, slots=1):
        self.hosts.append(self.get_domain(url))
        await super().wait(url, slots)


@needs_db
@needs_node
def test_crawl_end_to_end_with_expiry(db, monkeypatch):
    import board_server
    _, conn = db
    server, origin = board_server.serve()
    monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)
    monkeypatch.setenv("CATALOG_URL", "")
    monkeypatch.setenv("CAREERAGENT_USER_AGENT", sh.USER_AGENT)  # main() sets it for the whole process
    monkeypatch.setenv("CRAWLER_MODE", "selfhost")  # IP guard on, as in the image; the fixture origin is allowed
    board_server.USER_AGENTS.clear()  # other tests fetch with other identities
    saved = json.loads(json.dumps(board_server.BOARDS))
    try:
        sh.write_catalog(conn, sh.catalog_rows([ACME, GLOBEX, {"company": "Gone Inc", "provider": "greenhouse",
                                                                "api": "https://boards-api.greenhouse.io/v1/boards/gone/jobs"},
                                                 {"company": "Browser Only", "provider": "powergrid", "careers_url": "https://x.example"}],
                                                "bundled", []))
        conn.execute("INSERT INTO selfhost_boards (catalog_id, selected) VALUES ('acme-robotics', true), ('globex', true),"
                     " ('gone-inc', true), ('browser-only', true)")
        limiter = CountingLimiter()
        r = asyncio.run(sh.crawl(conn, sh.boards_for(conn, None), limiter=limiter))
        assert (r["seen"], r["new"], r["expired"]) == (5, 5, 0)
        errs = {e["board"]: e["error"] for e in r["errors"]}
        assert set(errs) == {"gone-inc", "browser-only"} and "404" in errs["gone-inc"] and errs["browser-only"].startswith("needs_browser")
        assert "boards-api.greenhouse.io" in limiter.hosts and "api.lever.co" in limiter.hosts, "listings go through the limiter"
        assert any(h.startswith("127.0.0.1") for h in limiter.hosts), "description pages too"
        assert board_server.USER_AGENTS == {sh.USER_AGENT}, "listings (node) and pages (python) identify the crawler"
        rows = dict(q(conn, "SELECT title, raw_description FROM jobs WHERE status = 'active'"))
        assert len(rows) == 5 and "React and TypeScript" in rows["Frontend Engineer"], "a listing without text gets its page fetched"
        sre = q(conn, "SELECT company, country_code, workplace_type, ats_provider, skills, search_tsv IS NOT NULL FROM jobs WHERE title = 'Site Reliability Engineer'")[0]
        assert sre[:4] == ("Globex", "IN", "hybrid", "lever") and "terraform" in sre[4] and sre[5]
        run = q(conn, "SELECT boards, jobs_seen, jobs_new, jobs_expired, finished_at IS NOT NULL, jsonb_array_length(errors) FROM selfhost_crawl_runs")
        assert run == [(4, 5, 5, 0, True, 2)]

        board_server.BOARDS["greenhouse"]["acme"].pop(1)  # Data Analyst closes
        r = asyncio.run(sh.crawl(conn, sh.boards_for(conn, ["acme-robotics"]), limiter=limiter))
        assert (r["seen"], r["new"], r["expired"]) == (2, 0, 1)
        assert q(conn, "SELECT status FROM jobs WHERE title = 'Data Analyst'") == [("expired",)]

        board_server.BOARDS["greenhouse"]["acme"] = []  # an empty answer proves nothing: no expiry
        r = asyncio.run(sh.crawl(conn, sh.boards_for(conn, ["acme-robotics"]), limiter=limiter))
        assert r["expired"] == 0 and q(conn, "SELECT count(*) FROM jobs WHERE status = 'active'") == [(4,)]

        board_server.BOARDS["greenhouse"]["acme"] = saved["greenhouse"]["acme"]  # listed again: back to active
        asyncio.run(sh.crawl(conn, sh.boards_for(conn, ["acme-robotics"]), limiter=limiter))
        assert q(conn, "SELECT status FROM jobs WHERE title = 'Data Analyst'") == [("active",)]
    finally:
        board_server.BOARDS.clear()
        board_server.BOARDS.update(saved)
        server.shutdown()


@needs_db
@needs_node
def test_live_progress_and_retry(db, monkeypatch):
    import board_server
    _, conn = db
    server, origin = board_server.serve()
    monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)
    monkeypatch.setenv("CRAWL_RETRY_DELAY", "0")
    monkeypatch.setattr(sh, "HEARTBEAT_S", 0.05)
    board_server.FLAKY["left"] = 1
    snaps = []
    real_write = sh.Progress.write

    def recording_write(self):
        real_write(self)
        if self.conn is not None:
            snaps.append(sh.state(conn, sh.PROGRESS_KEY))
    monkeypatch.setattr(sh.Progress, "write", recording_write)
    try:
        sh.write_catalog(conn, sh.catalog_rows([{"company": "Flaky Co", "provider": "greenhouse",
                                                 "api": "https://boards-api.greenhouse.io/v1/boards/flaky/jobs"},
                                                GLOBEX, {"company": "Browser Only", "provider": "powergrid", "careers_url": "https://x.example"}],
                                               "bundled", []))
        conn.execute("INSERT INTO selfhost_boards (catalog_id, selected) VALUES ('flaky-co', true), ('globex', true), ('browser-only', true)")
        r = asyncio.run(sh.crawl(conn, sh.boards_for(conn, None), limiter=CountingLimiter()))
    finally:
        server.shutdown()
    assert r["seen"] == 5 and [e["board"] for e in r["errors"]] == ["browser-only"], "the 503 was retried, not an error"
    assert sh.state(conn, sh.PROGRESS_KEY) is None, "cleared when the run ends"
    first, last = snaps[0], snaps[-1]
    assert first["run_id"] == r["run_id"] and first["boards_total"] == 3 and first["boards_done"] == 0
    assert last["boards_done"] == 3 and last["jobs_seen"] == 5 and last["jobs_new"] == 5 and last["errors"] == 1
    assert {"fetching_listings", "fetching_descriptions"} <= {c["phase"] for s in snaps for c in s["current"]}  # Globex lv-2 has no inline text
    assert all(s["phase"] == min((c["phase"] for c in s["current"]), key=sh._PHASE_ORDER.index) for s in snaps if s["current"]), \
        "the run's phase is the slowest board in flight"
    assert any(c["company"] == "Globex" and c["provider"] == "lever" for s in snaps for c in s["current"]), "current board + provider"
    texts = [e["text"] for e in last["events"]]
    assert "Crawling 3 boards" in texts and "Fetched 3 jobs from Flaky Co" in texts and "Fetched 2 jobs from Globex" in texts
    assert "Skipped Browser Only: needs a browser" in texts and any(t.startswith("Retry Flaky Co: HTTP 503") for t in texts)
    assert len(last["events"]) <= sh.MAX_EVENTS and all(set(s) >= {"started_at", "updated_at", "phase"} for s in snaps)
    assert all(not s["current"] or s["phase"] != "loading_catalog" for s in snaps)


@needs_db
@needs_node
def test_recrawl_keeps_api_enrichment(db, monkeypatch):
    """The API's optional enrichment merges v2 fields with schema_version 2; a re-listing must not wipe them (pg._META)."""
    import board_server
    _, conn = db
    server, origin = board_server.serve()
    monkeypatch.setenv("CAREERAGENT_FIXTURE_ORIGIN", origin)
    try:
        sh.write_catalog(conn, sh.catalog_rows([ACME], "bundled", []))
        conn.execute("INSERT INTO selfhost_boards (catalog_id, selected) VALUES ('acme-robotics', true)")
        asyncio.run(sh.crawl(conn, sh.boards_for(conn, None), limiter=CountingLimiter()))
        conn.execute("""UPDATE jobs SET structured_metadata = structured_metadata || '{"schema_version": 2, "enriched_at": "2026-11-28T10:00:00Z",
            "enrich_model": "stub", "job_category": "software_engineering", "tech_stack": ["Rust"]}' WHERE title = 'Senior Backend Engineer'""")
        asyncio.run(sh.crawl(conn, sh.boards_for(conn, None), limiter=CountingLimiter()))
    finally:
        server.shutdown()
    meta, category, status = q(conn, "SELECT structured_metadata, job_category, status FROM jobs WHERE title = 'Senior Backend Engineer'")[0]
    assert (meta["enrich_model"], meta["selfhost_board"], category, status) == ("stub", "acme-robotics", "software_engineering", "active")
    assert "rules" in meta, "the crawler's rules stay next to the enrichment"


@needs_db
def test_stale_runs_are_closed(db):
    _, conn = db
    conn.execute("INSERT INTO selfhost_crawl_runs (started_at) VALUES (now())")
    conn.execute("""INSERT INTO selfhost_state (key, value) VALUES ('crawl_progress', '{"phase": "saving"}')""")
    assert sh.close_stale_runs(conn) == 1
    assert sh.state(conn, sh.PROGRESS_KEY) is None, "a stopped crawler's progress goes too"
    assert q(conn, "SELECT finished_at IS NOT NULL, errors->0->>'error' FROM selfhost_crawl_runs")[0][0]
