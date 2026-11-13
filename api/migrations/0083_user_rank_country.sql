-- 0083: on-demand ranking of one extra country outside the profile's own scope (Jobs country switch).
-- Rows live in user_rank_scores under version = -id (negative, so the base version swap and purge leave them alone).
-- built_hash is the profile hash the rows were scored for; they are served only while it equals the user's current hash.
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS user_rank_country (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    country TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'building', 'ready', 'failed')),
    profile_hash TEXT,
    built_hash TEXT,
    scanned INT NOT NULL DEFAULT 0,
    total_estimate INT,
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    started_at TIMESTAMP WITH TIME ZONE,
    finished_at TIMESTAMP WITH TIME ZONE,
    run_after TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    error TEXT,
    UNIQUE (user_id, country)
);
CREATE INDEX IF NOT EXISTS idx_user_rank_country_run ON user_rank_country (run_after) WHERE state IN ('queued', 'building', 'failed');
