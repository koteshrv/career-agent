-- 0038: daily freshness (career-agent-seeder scripts/freshness.py). Copy to career-agent-api/migrations; not applied yet.
-- Check the number first: api main stops at 0035, 0036/0037 are assumed taken by branches in flight.
--
-- Storage, per year (churn is a guess until board_runs has measured it: ~3,000 closes a day = 1.1M events):
--   job_status_events  ~56 bytes a row, no btree        ~60 MB/yr
--   board_runs         ~80 bytes a row, ~5k boards, the script prunes to 90 days    ~36 MB, flat
--                      (every day stays in fresh/<date>/boards.jsonl on the WD disk)
--   job_reposts, company_boards, first_seen_at          ~5 MB
-- No per-job-per-day sightings: "last seen" of an active job is company_boards.last_verified_at.

SET LOCAL lock_timeout = '10s';

-- Immutable (nothing updates it). No backfill, no rewrite: existing rows stay NULL, new rows get the insert time;
-- read COALESCE(first_seen_at, created_at). The upsert never names this column.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS first_seen_at timestamptz;
ALTER TABLE jobs ALTER COLUMN first_seen_at SET DEFAULT now();

-- One row per board of the fixed list: the safety nets' state, and the company-level last_verified.
-- A job's effective verification time:
--   GREATEST(j.last_verified_at, (SELECT max(last_verified_at) FROM company_boards b WHERE b.company = j.company))
CREATE TABLE IF NOT EXISTS company_boards (
  id               serial PRIMARY KEY,
  board            text NOT NULL UNIQUE,          -- the name in fresh/boards.json (pre-rename company)
  company          text NOT NULL,                 -- jobs.company (display name)
  first_run_at     timestamptz NOT NULL,
  last_ok_at       timestamptz,                   -- last run without an error
  last_nonempty_at timestamptz,                   -- last run that listed a job
  last_verified_at timestamptz,                   -- last run that proved the whole board (closes allowed)
  last_listed      int,                           -- baseline of the partial-listing guard
  fail_runs        int NOT NULL DEFAULT 0,        -- errors since the last ok run
  empty_runs       int NOT NULL DEFAULT 0,        -- empty ok runs since the last non-empty one
  hold_runs        int NOT NULL DEFAULT 0,        -- consecutive partial-guard holds at a stable count
  held_listed      int,
  hidden           boolean NOT NULL DEFAULT false -- chronic board: its jobs carry hidden_reason = 'board_down'
);
CREATE INDEX IF NOT EXISTS idx_company_boards_company ON company_boards (company);

CREATE TABLE IF NOT EXISTS board_runs (
  run_date  date NOT NULL,
  board_id  int  NOT NULL,
  listed    int  NOT NULL,
  new_jobs  int  NOT NULL DEFAULT 0,
  closed    int  NOT NULL DEFAULT 0,
  outcome   text NOT NULL,                        -- clean | error | truncated | partial | empty | board_brake | hide | ...
  PRIMARY KEY (run_date, board_id)
);

-- Closes and reopens only: the opening is jobs.first_seen_at. No foreign key (jobs are never deleted) and no btree.
-- reason: 'u' gone from its board, 'e' empty board net, 'c' chronic board net, 'r' reopened (the only one to active).
CREATE TABLE IF NOT EXISTS job_status_events (
  job_id uuid NOT NULL,
  at     timestamptz NOT NULL DEFAULT now(),
  reason "char" NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_status_events_at ON job_status_events USING brin (at);

-- A new URL with the same board and role (groups.title_key) as a job that has been closed.
CREATE TABLE IF NOT EXISTS job_reposts (
  job_id          uuid PRIMARY KEY,
  previous_job_id uuid NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);

-- The seeder's role, where it exists (career-agent-infra api/create-seeder-role.sh).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seeder_writer') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON company_boards, board_runs TO seeder_writer;
    GRANT SELECT, INSERT ON job_status_events, job_reposts TO seeder_writer;
    GRANT USAGE ON SEQUENCE company_boards_id_seq TO seeder_writer;
  END IF;
END $$;
