-- 0039: the list routes that read every active job. A seq scan of the jobs heap (descriptions and metadata inline) is
-- what made them take seconds cold on a small server; these read a narrow index instead, in the order they need.
--   idx_jobs_active_company: GET /v1/companies and /v1/countries (index-only) and the default feed's newest posting per
--     company (index-only worldwide; a country filter reads location from the heap). `company` is INCLUDEd because an
--     index-only scan cannot use an expression index without the expression's column.
--   idx_jobs_visible_id: the sitemap's shard starts and pages.
-- Index-only scans need the visibility map, so jobs (rewritten by re-verification) also gets vacuumed sooner.
--
-- The migration runner wraps each file in a transaction, so this cannot be CONCURRENTLY, and these builds would block
-- writes to jobs. To skip that wait on a large deployment, build them by hand first with the same statements plus CONCURRENTLY;
-- IF NOT EXISTS then makes this a no-op. The first fails on a company name over ~1,300 bytes: check max(octet_length(company)).

SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS idx_jobs_active_company ON jobs (LOWER(TRIM(company)), posted_at DESC NULLS LAST, created_at DESC)
  INCLUDE (company, id, hidden_reason, country_code) WHERE status = 'active' AND is_flagged = false;
CREATE INDEX IF NOT EXISTS idx_jobs_visible_id ON jobs (id)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;

ALTER TABLE jobs SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
