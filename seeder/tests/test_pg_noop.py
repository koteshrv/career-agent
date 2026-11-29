"""
database/pg.upsert_jobs skips rows that would not change: every UPDATE of the API's
jobs table fires a trigger and writes a new row version, so an identical re-push only
gets the (12-hour-limited) last_verified_at refresh.
"""
import contextlib
import hashlib
import json
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from database import pg

ROW = {"fingerprint": "f1", "company": "Acme", "title": "Engineer", "url": "https://acme.example/jobs/1",
       "location": "Pune, India", "raw_description": "x" * 200, "cleaned_description": "y" * 200,
       "structured_metadata": {"remote_policy": "hybrid"}, "ats_provider": "greenhouse", "country_code": "IN",
       "workplace": "hybrid", "date_posted": (datetime.now(timezone.utc) - timedelta(days=3)).isoformat()}


def stored(row, **over):
    """The _EXISTING row Postgres would return for `row` once upserted."""
    p = pg.to_params(row)
    r = {"status": "active", "company": p["company"], "title": p["title"], "location": p["location"], "url": p["url"],
         "ats": p["ats_provider"], "workplace": p["workplace_type"], "cc": p["country_code"],
         "cleaned_md5": hashlib.md5(p["cleaned_description"].encode()).hexdigest(), "hash": p["content_hash"],
         "meta": json.loads(p["structured_metadata"]), "posted": datetime.fromisoformat(p["posted_at"]),
         "group": p["group_id"]}
    r.update(over)
    return (p["fingerprint"], *r.values())


class FakeConn:
    def __init__(self, existing):
        self.existing, self.calls = existing, []

    @contextlib.contextmanager
    def transaction(self):
        yield

    @contextlib.contextmanager
    def cursor(self):
        yield self

    def execute(self, sql, args):
        self.calls.append((sql, args))

    def executemany(self, sql, rows):
        self.calls.append((sql, [r["fingerprint"] for r in rows]))

    def fetchall(self):
        return self.existing

    def upserted(self):
        return [fps for sql, fps in self.calls if sql is pg._UPSERT]

    def verified(self):
        return [args[0] for sql, args in self.calls if sql is pg._VERIFIED]


def push(existing, rows):
    conn = FakeConn(existing)
    sent = pg.upsert_jobs(conn, rows)
    return conn, sent


def test_an_identical_row_is_only_verified():
    conn, sent = push([stored(ROW)], [ROW])
    assert sent == 0 and conn.upserted() == [] and conn.verified() == [["f1"]]


def test_new_and_changed_rows_are_upserted_and_everything_is_verified():
    new = {**ROW, "fingerprint": "f2", "url": "https://acme.example/jobs/2"}
    conn, sent = push([stored(ROW, meta={"remote_policy": "remote"})], [ROW, new])
    assert sent == 2 and conn.upserted() == [["f1", "f2"]] and conn.verified() == [["f1", "f2"]]


def test_each_field_the_upsert_sets_counts_as_a_change():
    old_posted = datetime.fromisoformat(pg.to_params(ROW)["posted_at"])
    for over in ({"status": "expired"}, {"title": "Old title"}, {"location": None}, {"workplace": "onsite"},
                 {"ats": "lever"}, {"cc": None}, {"cleaned_md5": None}, {"hash": "other"},
                 {"posted": None}, {"posted": old_posted + timedelta(days=1)}):
        assert push([stored(ROW, **over)], [ROW])[1] == 1, over


def test_what_the_upsert_would_keep_is_not_a_change():
    # COALESCE / CASE / LEAST in _UPSERT keep the stored value for these.
    sparse = {**ROW, "ats_provider": None, "country_code": "", "cleaned_description": None,
              "raw_description": None, "structured_metadata": {}, "date_posted": None}
    assert push([stored(ROW, ats="greenhouse")], [sparse])[1] == 1  # detect_ats_provider fills "custom": a change
    sparse["url"] = "https://boards.greenhouse.io/acme/1"
    assert push([stored(ROW, url=sparse["url"])], [sparse])[1] == 0
    earlier = datetime.fromisoformat(pg.to_params(ROW)["posted_at"]) - timedelta(days=1)
    assert push([stored(ROW, posted=earlier)], [ROW])[1] == 0  # LEAST keeps the earlier date


def test_sql_guards():
    assert "IS DISTINCT FROM" in pg._UPSERT.split("ON CONFLICT")[1]
    assert "last_verified_at" not in pg._UPSERT.split("WHERE")[1]  # the guard never looks at it
    assert "interval '12 hours'" in pg._VERIFIED


def test_postgres_noop_upsert_writes_nothing():
    """Against a real career-agent-api schema (TEST_DATABASE_URL): a second identical
    push leaves the row version (xmin), updated_at and search_tsv untouched."""
    dsn = os.environ.get("TEST_DATABASE_URL")
    if not dsn:
        print("skip test_postgres_noop_upsert_writes_nothing (TEST_DATABASE_URL not set)")
        return
    rows = [{**ROW, "fingerprint": f"{i:064x}", "url": f"https://acme.example/jobs/n{i}"} for i in range(3)]
    fps = [r["fingerprint"] for r in rows]
    q = "SELECT job_fingerprint, xmin::text, updated_at, search_tsv::text FROM jobs WHERE job_fingerprint = ANY(%s) ORDER BY 1"
    with pg.connect(dsn) as conn:
        try:
            assert pg.upsert_jobs(conn, rows) == 3
            first = conn.execute(q, (fps,)).fetchall()
            assert all("'engin'" in r[3] for r in first)
            assert pg.upsert_jobs(conn, rows) == 0
            assert conn.execute(q, (fps,)).fetchall() == first
            # A changed title is written, and only that row.
            assert pg.upsert_jobs(conn, [{**rows[0], "title": "Data Scientist"}] + rows[1:]) == 1
            after = conn.execute(q, (fps,)).fetchall()
            assert after[1:] == first[1:] and "'scientist'" in after[0][3] and after[0][2] > first[0][2]
            # A stale row gets its verify refresh even when nothing else changed.
            conn.execute("UPDATE jobs SET last_verified_at = now() - interval '1 day' WHERE job_fingerprint = ANY(%s)", (fps,))
            assert pg.upsert_jobs(conn, rows[1:]) == 0
            fresh = conn.execute("SELECT count(*) FROM jobs WHERE job_fingerprint = ANY(%s) AND last_verified_at > now() - interval '1 minute'", (fps,)).fetchone()[0]
            assert fresh == 2
            assert pg.mark_verified(conn, fps) == 1  # rows[0] only; the others were refreshed just now
        finally:
            conn.execute("DELETE FROM jobs WHERE job_fingerprint = ANY(%s)", (fps,))


def test_group_id_is_pushed_and_a_missing_one_keeps_the_stored_group():
    sql = pg._UPSERT
    assert "%(group_id)s" in sql and "group_id            = COALESCE(EXCLUDED.group_id, jobs.group_id)" in sql
    assert "jobs.group_id)" in sql.split("IS DISTINCT FROM")[0]
    p = pg.to_params({"fingerprint": "f", "company": "A", "title": "T", "url": "https://a.example/1",
                      "raw_description": "Role\n\n" + "line of text " * 30, "group_id": "g1"})
    assert p["group_id"] == "g1"
