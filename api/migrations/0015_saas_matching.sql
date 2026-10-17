-- 0015: background matching for hosted users (server-side profile, stored
-- scores, daily digest) and node tokens for self-hosted installs.

-- The matching profile the cron scores against (src/saas/profile.ts).
CREATE TABLE IF NOT EXISTS user_profiles (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One score per user per job: the primary key is what keeps a re-run of
-- POST /v1/cron/match from scoring (and billing) a job twice.
CREATE TABLE IF NOT EXISTS user_job_scores (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    score INT NOT NULL CHECK (score BETWEEN 0 AND 100),
    reason TEXT,
    scored_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    emailed_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (user_id, job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_job_scores_recent ON user_job_scores(user_id, scored_at DESC);

-- Credentials a self-hosted install sends as x-node-token. token_hash is
-- sha256(hex) of the token; the token itself is shown once and never stored.
CREATE TABLE IF NOT EXISTS node_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_node_tokens_user ON node_tokens(user_id);
