-- 0080: index for filtered visible jobs by country_code and recency.
-- Optimizes searches narrowing by country (e.g. IN) when sorting by recency.
-- On a large deployment build it by hand first, then IF NOT EXISTS makes this a no-op.
SET LOCAL lock_timeout = '10s';
CREATE INDEX IF NOT EXISTS idx_jobs_visible_country_sort ON jobs (country_code, (COALESCE(posted_at, created_at)) DESC NULLS LAST)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
