-- 0085: admin observability. error_log (5xx, unhandled errors, cron failures, client errors; src/errorLog.ts) and cron_runs
-- (one row per cron / background run, src/cronRuns.ts). Both pruned nightly after RETENTION_DAYS (src/retention.ts).
-- New tables, so no rewrite. body_excerpt is redacted and <= 2 KB, stack <= 4 KB (enforced in code).
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS error_log (
    id BIGSERIAL PRIMARY KEY,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    req_id TEXT,
    method TEXT,
    route TEXT,
    status INT,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    source TEXT NOT NULL DEFAULT 'api', -- 'api' | 'cron' | 'client'
    message TEXT,
    body_excerpt TEXT,
    stack TEXT,
    ua TEXT
);
CREATE INDEX IF NOT EXISTS idx_error_log_at ON error_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_error_log_req ON error_log (req_id);
CREATE INDEX IF NOT EXISTS idx_error_log_status ON error_log (status);
CREATE TABLE IF NOT EXISTS cron_runs (
    id BIGSERIAL PRIMARY KEY,
    job TEXT NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    finished_at TIMESTAMP WITH TIME ZONE,
    status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'ok' | 'error' | 'timeout'
    duration_ms INT,
    error TEXT,
    stats JSONB
);
CREATE INDEX IF NOT EXISTS idx_cron_runs_started ON cron_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cron_runs_job ON cron_runs (job, started_at DESC);
-- Owner-editable cost settings (src/saas/costSettings.ts): key model_prices | fixed_costs | fx. Nothing is seeded here;
-- until the owner saves, the API shows its built-in defaults.
CREATE TABLE IF NOT EXISTS cost_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_by TEXT
);
