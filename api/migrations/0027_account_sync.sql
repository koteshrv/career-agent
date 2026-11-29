-- 0027: account sync (src/saas/sync.ts). The full profile, the pipeline, drafts and saved answers move from the
-- browser to the account, so every device shows the same. Free text (`data`) is AES-256-GCM encrypted with
-- FILE_ENC_KEY, like stored files; status, dates and job ids stay plain so aggregates are plain SQL. Every table
-- goes with the user (ON DELETE CASCADE).

-- Scores now also come from POST /v1/ai/evaluate (source 'evaluate'), not only the match cron ('match'). The cron's
-- daily allowance, prune and digest count 'match' rows only.
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS verdict TEXT CHECK (verdict IN ('PASS', 'MARGINAL', 'FAIL'));
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS matches JSONB;
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS gaps JSONB;
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'match' CHECK (source IN ('match', 'evaluate'));

-- The web app's whole profile (contact, experience, education, search defaults, pins), one encrypted JSON document.
-- user_profiles keeps the plain matching profile the cron reads.
CREATE TABLE IF NOT EXISTS user_profile_details (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data BYTEA NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per tracked posting. id is the client's (a CareerAgent job id, or app_… for a posting saved elsewhere);
-- job_id is set when it is a CareerAgent job, so "5 applied, 3 interviewing" per job is a GROUP BY job_id, status.
-- data: company, title, location, url, salary, notes, contact.
CREATE TABLE IF NOT EXISTS user_pipeline (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED')),
    applied_at TIMESTAMP WITH TIME ZONE,
    follow_up_at TIMESTAMP WITH TIME ZONE,
    followed_up BOOLEAN NOT NULL DEFAULT FALSE,
    data BYTEA NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_user_pipeline_job ON user_pipeline(job_id, status) WHERE job_id IS NOT NULL;

-- Generated drafts, newest 24 per user. key_hash: HMAC of the client's key (it can hold a company and title).
CREATE TABLE IF NOT EXISTS user_drafts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('resume', 'cover_letter', 'cold_email')),
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    data BYTEA NOT NULL,
    saved_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, key_hash)
);

-- Saved application answers (question to answer), newest 200 per user. key_hash: HMAC of the normalized question.
CREATE TABLE IF NOT EXISTS user_answers (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL,
    data BYTEA NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, key_hash)
);
