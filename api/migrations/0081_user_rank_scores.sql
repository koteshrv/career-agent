-- 0081: stored per-user match scores (Rank all is a read, not a scan; see docs/ESTIMATE_VALIDATION.md "Stored scoring").
-- user_rank_scores: only rows whose base (similarity-free) score clears RANK_STORE_FLOOR, capped to RANK_STORE_MAX per user.
-- `version` lets a rebuild write beside the served rows and swap atomically (user_rank_state.version), so the PK has it.
-- user_rank_state: one row per user: the profile hash the rows were built for, build progress and the incremental cursor.
-- Both tables are new and empty: no rewrite. The index is on an empty table, so the plain CREATE INDEX is instant.
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS user_rank_scores (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    version INT NOT NULL,
    base SMALLINT NOT NULL,   -- match score without the similarity bonus (the gate)
    sim REAL,                 -- cosine similarity to the profile embedding, NULL when the job has none (or no profile vector)
    score SMALLINT NOT NULL,  -- the shown estimate, bonus included
    PRIMARY KEY (user_id, version, job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_rank_scores_top ON user_rank_scores (user_id, version, score DESC);
CREATE INDEX IF NOT EXISTS idx_user_rank_scores_job ON user_rank_scores (job_id);  -- ON DELETE CASCADE from jobs
CREATE TABLE IF NOT EXISTS user_rank_state (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile_hash TEXT NOT NULL,            -- the hash the rows SHOULD be built for
    built_hash TEXT,                       -- the hash of the served version
    version INT NOT NULL DEFAULT 0,        -- served version (0: nothing to serve yet)
    build_version INT NOT NULL DEFAULT 0,  -- highest version allocated (the one being built, or the served one)
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('idle', 'queued', 'building', 'ready', 'failed')),
    scanned INT NOT NULL DEFAULT 0,
    total_estimate INT,
    started_at TIMESTAMP WITH TIME ZONE,
    finished_at TIMESTAMP WITH TIME ZONE,
    scored_through TIMESTAMP WITH TIME ZONE,  -- (created_at, id) of the last job scored: the build's cursor, then the incremental one
    scored_through_id UUID,
    run_after TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    attempts INT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    forced_at TIMESTAMP WITH TIME ZONE,    -- last forced rebuild (rate limit)
    error TEXT,                            -- a short code, never user data
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_rank_state_run ON user_rank_state (run_after) WHERE state IN ('queued', 'building', 'failed');
