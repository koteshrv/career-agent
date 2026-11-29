"""
Daily freshness of the fixed company list: what one day's board listings mean for the jobs table.

Pure decisions first (decide_board, plan_run), the Postgres side last (load_db, execute). The script around it,
with the files and the fetch/apply split, is scripts/freshness.py; the schema is docs/migrations/0038_job_freshness.sql.

A job belongs to the one board whose listing brought it in (known.tsv), so a board can only ever close its own jobs:
aggregator rows, Work at a Startup rows and anything else not in a pulled board are never touched.

The status change is all a group needs: group_size and search collapse count active members at query time
(career-agent-api src/groups.ts), so a closed member shrinks its group and a group with none left is gone.
"""
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Dict, Iterable, List, Optional, Set

PARTIAL_RATIO = 0.5      # listed below this share of the last good run: not believed
PARTIAL_MIN_BASELINE = 5
PARTIAL_RELEASE_RUNS = 3  # ... until this many runs in a row agree on the lower count (+-20%)
BRAKE_STABLE, BRAKE_OVERLAP = 0.8, 0.5  # a listing >= 80% of last run's that still holds >= 50% of the active jobs is not a broken listing: no brake
BOARD_BRAKE_PCT, BOARD_BRAKE_MIN = 0.30, 20  # closes more than max(these) of a board: hold it for a person
RUN_BRAKE_PCT, RUN_BRAKE_MIN = 0.05, 2000    # closes more than max(these) of all active jobs: close nothing today
EMPTY_DAYS, EMPTY_MIN_RUNS = 14, 7
HIDE_DAYS, HIDE_MIN_RUNS = 14, 7
EXPIRE_DAYS, EXPIRE_MIN_RUNS = 60, 30
# A board that keeps listing a posting never reports it gone (Lightspeed's consider board still lists instahyre jobs dated February), so a
# stated posting date older than this closes it (reason 'a'; never reopened by a listing, a repost has a new URL). NULL dates are left alone:
# created_at is when we first saw it, not how old the posting is. 0 switches it off.
AGE_EXPIRE_DAYS = 120
# Only aggregator boards relist other sites' postings long after they close. A company's own ATS listing an old date is usually an
# evergreen opening that is still live: those stay, and the For you order already sinks them (freshness penalty in the API).
AGE_EXPIRE_PROVIDERS = ['consider', 'getro', 'remotive', 'jobicy', 'himalayas', 'workingnomads']
# The MIN_RUNS: a pipeline outage is not board evidence. Days alone would condemn every failing board on the day
# after a two-week gap in the cron.


@dataclass
class BoardState:
    board: str
    company: str = ""
    id: Optional[int] = None
    first_run_at: Optional[datetime] = None
    last_ok_at: Optional[datetime] = None
    last_nonempty_at: Optional[datetime] = None
    last_verified_at: Optional[datetime] = None
    last_listed: Optional[int] = None
    fail_runs: int = 0
    empty_runs: int = 0
    hold_runs: int = 0
    held_listed: Optional[int] = None
    hidden: bool = False


@dataclass
class Decision:
    board: str
    outcome: str                # what the run row says: clean, error, truncated, partial, empty, board_brake, hide, ...
    close: Set[str] = field(default_factory=set)
    reason: str = "u"           # job_status_events.reason of the closes
    hide: bool = False
    unhide: bool = False
    verified: bool = False


def decide_board(s: BoardState, listed: Set[str], active: Set[str], error, truncated, now: datetime,
                 release: bool = False, complete: bool = False) -> Decision:
    """One board's run. Updates `s` in place; closes only what this run proved gone."""
    s.first_run_at = s.first_run_at or now
    d = Decision(s.board, "clean")
    if error:
        s.fail_runs += 1
        age = now - (s.last_ok_at or s.first_run_at)
        if age >= timedelta(days=EXPIRE_DAYS) and s.fail_runs >= EXPIRE_MIN_RUNS:
            d.outcome, d.close, d.reason = "chronic_expire", set(active), "c"
        elif age >= timedelta(days=HIDE_DAYS) and s.fail_runs >= HIDE_MIN_RUNS:
            d.outcome, d.hide = "hide", not s.hidden
            s.hidden = True
        else:
            d.outcome = "error"
        return d

    s.last_ok_at, s.fail_runs = now, 0
    if s.hidden:
        s.hidden, d.unhide = False, True
    if not listed:
        s.empty_runs += 1
        s.last_nonempty_at = s.last_nonempty_at or s.first_run_at
        if now - s.last_nonempty_at >= timedelta(days=EMPTY_DAYS) and s.empty_runs >= EMPTY_MIN_RUNS:
            d.outcome, d.close, d.reason = "empty_expire", set(active), "e"
        else:
            d.outcome = "empty"
        return d

    s.last_nonempty_at, s.empty_runs = now, 0
    if truncated:  # the source itself said this is not the whole board
        d.outcome = "truncated"
        return d

    n = len(listed)
    baseline = s.last_listed if s.last_listed is not None else len(active)
    prior = baseline  # what the board listed last run, before this run replaces it
    if baseline >= PARTIAL_MIN_BASELINE and n < baseline * PARTIAL_RATIO:
        stable = s.held_listed is not None and abs(n - s.held_listed) <= 0.2 * s.held_listed
        s.hold_runs, s.held_listed = s.hold_runs + 1 if stable else 1, n
        if s.hold_runs < PARTIAL_RELEASE_RUNS:
            d.outcome = "partial"
            return d
    s.hold_runs, s.held_listed, s.last_listed = 0, None, n

    gone = active - listed
    # The brake is for a listing that broke, not for a board that churns: once a board is held its stale jobs pile up, the gone share only grows
    # and it stayed held forever (~160 boards, every day since 2026-11-02, Jci/Microsoft/Wipro...). A listing that is as big as last run's and
    # still contains at least half of the active jobs is a working listing: close what is gone (a wrong close is reopened when the job is listed again).
    # complete: the provider reported a total and we listed all of it (Ericsson, Worley, Ford: 45-58% of the stored jobs were gone, all genuinely).
    working = n >= BRAKE_STABLE * prior and (complete or len(active & listed) >= BRAKE_OVERLAP * len(active))
    if len(gone) > max(BOARD_BRAKE_MIN, BOARD_BRAKE_PCT * len(active)) and not release and not working:
        d.outcome = "board_brake"  # e.g. the provider changed its URL shape: every job looks gone and new
        return d
    d.close, d.verified = gone, True
    s.last_verified_at = now
    return d


def group_effects(closing: Iterable[str], db: Dict[str, dict]) -> Dict[str, int]:
    """What the closes do to groups, for the report (the writes need nothing extra)."""
    closing = set(closing)
    members: Dict[str, int] = {}
    for r in db.values():
        if r["status"] == "active" and r.get("group_id"):
            members[r["group_id"]] = members.get(r["group_id"], 0) + 1
    hit: Dict[str, int] = {}
    for fp in closing:
        g = db[fp].get("group_id")
        if g:
            hit[g] = hit.get(g, 0) + 1
    return {"groups_shrunk": sum(1 for g, n in hit.items() if members[g] > n),
            "groups_gone": sum(1 for g, n in hit.items() if members[g] == n)}


@dataclass
class Plan:
    decisions: List[Decision] = field(default_factory=list)
    states: Dict[str, BoardState] = field(default_factory=dict)
    reopen: List[str] = field(default_factory=list)
    reposts: List[tuple] = field(default_factory=list)  # (new fingerprint, previous fingerprint)
    run_brake: bool = False
    held_closes: int = 0
    groups: Dict[str, int] = field(default_factory=dict)

    @property
    def closes(self):
        return [(fp, d.reason, d.board) for d in self.decisions for fp in sorted(d.close)]


def plan_run(boards: Dict[str, dict], listed: Dict[str, Set[str]], known: Dict[str, str], db: Dict[str, dict],
             states: Dict[str, BoardState], names: Dict[str, str], now: datetime, closed_by_us: Set[str] = frozenset(),
             roles: Optional[Dict[str, str]] = None, new_fps: Iterable[str] = (), allow_mass_close: bool = False,
             release_boards: Iterable[str] = ()) -> Plan:
    """
    boards: this run's records {board: {"error":, "truncated":}}. A board with no record was not reached: untouched.
    listed: {board: fingerprints}. known: {fingerprint: board}. db: {fingerprint: {"status", "group_id"}}.
    roles: {fingerprint: role key} for repost detection, new_fps: the jobs being inserted today.
    """
    by_board: Dict[str, Set[str]] = {}
    for fp, b in known.items():
        if db.get(fp, {}).get("status") == "active":
            by_board.setdefault(b, set()).add(fp)
    p = Plan()
    release_boards = set(release_boards)
    everywhere = set().union(*listed.values()) if listed else set()
    for b, rec in boards.items():
        s = states.get(b) or BoardState(b)
        s.company = names.get(b, b)
        p.states[b] = s
        got = listed.get(b, set())
        # A URL another board still lists is not gone, whichever board brought it in first.
        active = by_board.get(b, set()) - (everywhere - got)
        total = rec.get("total_reported") or 0
        p.decisions.append(decide_board(s, got, active, rec.get("error"), rec.get("truncated"), now,
                                        release=b in release_boards, complete=total > 0 and len(got) >= total))
        # Listed again after we closed it: back it comes. A row a person expired has no event of ours and stays shut.
        p.reopen += sorted(fp for fp in got if db.get(fp, {}).get("status") == "expired" and fp in closed_by_us)

    n_close = sum(len(d.close) for d in p.decisions)
    n_active = sum(1 for r in db.values() if r["status"] == "active")
    if n_close > max(RUN_BRAKE_MIN, RUN_BRAKE_PCT * n_active) and not allow_mass_close:
        p.run_brake, p.held_closes = True, n_close
        for d in p.decisions:
            if d.close:
                d.close, d.outcome, d.verified = set(), "run_brake", False
    p.groups = group_effects((fp for fp, _, _ in p.closes), db)

    if roles:
        closed = {fp for fp, _, _ in p.closes} | {fp for fp, r in db.items() if r["status"] == "expired"}
        last: Dict[tuple, str] = {}
        for fp in closed:
            if fp in roles and fp in known:
                last[(known[fp], roles[fp])] = fp
        for fp in new_fps:
            prev = last.get((known.get(fp), roles.get(fp)))
            if prev:
                p.reposts.append((fp, prev))
    return p


# ---- Postgres ----------------------------------------------------------------------------------------------------

_LOAD = "SELECT job_fingerprint, status, group_id FROM jobs"
_CLOSED_BY_US = """SELECT j.job_fingerprint FROM jobs j WHERE j.status = 'expired'
                   AND j.id IN (SELECT job_id FROM job_status_events WHERE reason NOT IN ('r', 'a'))"""
_STATE_COLS = ("board", "company", "first_run_at", "last_ok_at", "last_nonempty_at", "last_verified_at", "last_listed",
               "fail_runs", "empty_runs", "hold_runs", "held_listed", "hidden")
_CLOSE = """WITH c AS (UPDATE jobs SET status = 'expired' WHERE job_fingerprint = ANY(%s) AND status = 'active' RETURNING id)
            INSERT INTO job_status_events (job_id, reason) SELECT id, %s::"char" FROM c"""
_AGE_EXPIRE = """WITH c AS (UPDATE jobs SET status = 'expired' WHERE id IN (
                   SELECT id FROM jobs WHERE status = 'active' AND ats_provider = ANY(%s) AND posted_at < now() - %s * interval '1 day' LIMIT %s) RETURNING id)
                 INSERT INTO job_status_events (job_id, reason) SELECT id, 'a'::"char" FROM c"""
_REOPEN = """WITH c AS (UPDATE jobs SET status = 'active' WHERE job_fingerprint = ANY(%s) AND status = 'expired' RETURNING id)
             INSERT INTO job_status_events (job_id, reason) SELECT id, 'r'::"char" FROM c"""
_HIDE = """UPDATE jobs SET structured_metadata = structured_metadata || '{"hidden_reason": "board_down"}'::jsonb
           WHERE job_fingerprint = ANY(%s) AND status = 'active' AND hidden_reason IS NULL"""
_UNHIDE = """UPDATE jobs SET structured_metadata = structured_metadata - 'hidden_reason'
             WHERE job_fingerprint = ANY(%s) AND hidden_reason = 'board_down'"""
_REPOST = """INSERT INTO job_reposts (job_id, previous_job_id)
             SELECT n.id, o.id FROM jobs n, jobs o WHERE n.job_fingerprint = %s AND o.job_fingerprint = %s
             ON CONFLICT DO NOTHING"""
_RUN = """INSERT INTO board_runs (run_date, board_id, listed, new_jobs, closed, outcome) VALUES (%s, %s, %s, %s, %s, %s)
          ON CONFLICT (run_date, board_id) DO UPDATE SET listed = EXCLUDED.listed, new_jobs = EXCLUDED.new_jobs,
          closed = EXCLUDED.closed, outcome = EXCLUDED.outcome"""
_PRUNE = "DELETE FROM board_runs WHERE run_date < %s::date - 90"
BATCH = 2000


def load_db(conn, need_tables: bool):
    """(db rows, closed_by_us, states). A dry run also works before migration 0038: no state yet."""
    import psycopg
    with conn.cursor() as cur:
        cur.execute(_LOAD)
        db = {fp: {"status": st, "group_id": g} for fp, st, g in cur}
        try:
            cur.execute(_CLOSED_BY_US)
            closed = {r[0] for r in cur}
            cur.execute("SELECT id, " + ", ".join(_STATE_COLS) + " FROM company_boards")
            states = {r[1]: BoardState(id=r[0], **dict(zip(_STATE_COLS, r[1:]))) for r in cur}
        except psycopg.errors.UndefinedTable:
            if need_tables:
                raise
            conn.rollback()
            closed, states = set(), {}
    return db, closed, states


def _batches(items):
    for i in range(0, len(items), BATCH):
        yield items[i:i + BATCH]


def execute(conn, plan: Plan, board_fps: Dict[str, List[str]], listed_counts: Dict[str, int],
            new_by_board: Dict[str, int], run_date) -> None:
    """Writes the plan. Rows first (each batch its own transaction, the database stays responsive), run records last, so a
    crash re-runs: closes and reopens are idempotent, and the run row is an upsert."""
    with conn.cursor() as cur:
        by_reason: Dict[str, List[str]] = {}
        for fp, reason, _ in plan.closes:
            by_reason.setdefault(reason, []).append(fp)
        for reason, fps in by_reason.items():
            for b in _batches(fps):
                with conn.transaction():
                    cur.execute(_CLOSE, (b, reason))
        for b in _batches(plan.reopen):
            with conn.transaction():
                cur.execute(_REOPEN, (b,))
        for d in plan.decisions:
            if d.unhide:  # nothing is hidden any more (flags stay in metadata); only clear stray board_down
                with conn.transaction():
                    cur.execute(_UNHIDE, (board_fps.get(d.board, []),))
        with conn.transaction():
            for fp, prev in plan.reposts:
                cur.execute(_REPOST, (fp, prev))
        with conn.transaction():
            for d in plan.decisions:
                s = plan.states[d.board]
                vals = [getattr(s, c) for c in _STATE_COLS]
                cur.execute(
                    f"INSERT INTO company_boards ({', '.join(_STATE_COLS)}) VALUES ({', '.join(['%s'] * len(vals))}) "
                    f"ON CONFLICT (board) DO UPDATE SET "
                    + ", ".join(f"{c} = EXCLUDED.{c}" for c in _STATE_COLS[1:]) + " RETURNING id", vals)
                cur.execute(_RUN, (run_date, cur.fetchone()[0], listed_counts.get(d.board, 0),
                                   new_by_board.get(d.board, 0), len(d.close), d.outcome))
            cur.execute(_PRUNE, (run_date,))


def expire_aged(conn, days: int = AGE_EXPIRE_DAYS, dry_run: bool = False) -> int:
    """Closes active aggregator-board jobs (AGE_EXPIRE_PROVIDERS) whose stated posting date is older than `days` (reason 'a'). Returns how many (dry run: would)."""
    if days <= 0:
        return 0
    with conn.cursor() as cur:
        if dry_run:
            cur.execute("SELECT count(*) FROM jobs WHERE status = 'active' AND ats_provider = ANY(%s) AND posted_at < now() - %s * interval '1 day'", (AGE_EXPIRE_PROVIDERS, days))
            return cur.fetchone()[0]
        total = 0
        while True:  # each batch its own transaction, as execute()
            with conn.transaction():
                cur.execute(_AGE_EXPIRE, (AGE_EXPIRE_PROVIDERS, days, BATCH))
                n = cur.rowcount
            total += n
            if n < BATCH:
                return total
