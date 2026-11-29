-- 0016: indexes the beta audit found missing, and the trigram index behind
-- company search.

-- The match cron's candidate scan (created_at > now() - 3 days). schema.sql
-- has had it; databases built from migrations never got it.
CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);

-- GET /v1/jobs?company= matches LOWER(company) LIKE '%term%', which only a
-- trigram index can serve. pg_trgm is a trusted extension: the database
-- owner can create it without superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_jobs_company_trgm ON jobs USING gin (LOWER(company) gin_trgm_ops);

-- The digest reads every unemailed score (POST /v1/cron/digest).
CREATE INDEX IF NOT EXISTS idx_user_job_scores_unemailed ON user_job_scores(scored_at) WHERE emailed_at IS NULL;

-- Expired sessions are deleted on sign-in (src/saas/session.ts).
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
