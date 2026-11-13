-- 0082: a partial index on the jobs that have no cities yet (and are listed). The city filter's "No city listed" arm is
-- `cities IS NULL`, which the GIN index on cities cannot answer, so the whole OR fell back to a full scan of jobs (5 to 10 s on the
-- Pi, past the 10 s statement timeout under load). With this, the planner can BitmapOr idx_jobs_cities with it. About 160k small entries.
-- On prod build it by hand first with CONCURRENTLY (docs/PI_DDL_ADDENDUM.sql), then IF NOT EXISTS makes this a no-op.
SET LOCAL lock_timeout = '10s';
CREATE INDEX IF NOT EXISTS idx_jobs_visible_nocity ON jobs (country_code)
  WHERE cities IS NULL AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
