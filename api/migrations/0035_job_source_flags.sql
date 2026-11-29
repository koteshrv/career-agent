-- 0035: the seeder's per-job flags and aggregator credit as columns, from structured_metadata (career-agent-seeder
-- database/job_flags.py and its source adapters):
--   hidden_reason  'staffing' | 'scam' | 'junk' | 'ghost', absent for a normal posting. Hidden from GET /v1/jobs, the
--                  default feed and For you unless include_hidden=1.
--   apply_process  'simple' | 'account_required' | 'unknown'.
--   source         'himalayas' | 'weworkremotely' | 'remotive' | 'workatastartup', absent for a direct ATS/career site.
--   source_url     the posting's page at that aggregator (the apply link their terms ask for).
-- STORED generated columns, so they can never disagree with the metadata and need no trigger. Adding them rewrites
-- the table under an ACCESS EXCLUSIVE lock: run on an empty (or small) jobs table; a deployment with data truncates jobs before this.
-- BEFORE triggers (jobs_before_write, jobs_promote_cols) must not read these columns (Postgres forbids it).

SET LOCAL lock_timeout = '10s';

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS hidden_reason text GENERATED ALWAYS AS (structured_metadata->>'hidden_reason') STORED,
  ADD COLUMN IF NOT EXISTS apply_process text GENERATED ALWAYS AS (structured_metadata->>'apply_process') STORED,
  ADD COLUMN IF NOT EXISTS source text GENERATED ALWAYS AS (structured_metadata->>'source') STORED,
  ADD COLUMN IF NOT EXISTS source_url text GENERATED ALWAYS AS (structured_metadata->>'source_url') STORED;

-- The default listing's rows (active, unflagged, not hidden) by recency: stage 1's recency-bounded pools
-- (src/saas/matching.ts, ORDER BY j.created_at DESC LIMIT n) and the visible-job filter of GET /v1/jobs and the feed.
CREATE INDEX IF NOT EXISTS idx_jobs_visible_created ON jobs (created_at DESC)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
