-- 0037: precomputed public stats (POST /v1/cron/rollup-stats rewrites every key in one transaction; GET /v1/stats/* only reads).
CREATE TABLE IF NOT EXISTS stats_snapshot (
    key text PRIMARY KEY,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
