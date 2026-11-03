-- 0050_status: the public status page (src/saas/status.ts, GET /v1/status/public). status_checks is written by the
-- /v1/cron/status-check cron and pruned to 30 days; incidents are the owner's notes (/v1/admin/incidents). Additive.
CREATE TABLE IF NOT EXISTS status_checks (
    id BIGSERIAL PRIMARY KEY,
    component TEXT NOT NULL,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ok BOOLEAN NOT NULL,
    latency_ms INT
);
CREATE INDEX IF NOT EXISTS idx_status_checks_at ON status_checks(at DESC);
CREATE TABLE IF NOT EXISTS incidents (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'minor' CHECK (severity IN ('info', 'minor', 'major')),
    component TEXT,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_incidents_started ON incidents(started_at DESC);
