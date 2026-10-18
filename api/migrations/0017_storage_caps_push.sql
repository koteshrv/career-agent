-- 0017: stored resumes and generated documents (encrypted objects in R2 or on
-- local disk, src/saas/storage.ts), the shared autofill label cache, web push
-- subscriptions, and the index behind the global AI spend check.

CREATE TABLE IF NOT EXISTS resumes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INT NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    text TEXT,                                        -- extracted by the client
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_resumes_user ON resumes(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resumes_one_primary ON resumes(user_id) WHERE is_primary;

CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind VARCHAR(32) NOT NULL,                        -- 'tailored_resume', 'cover_letter', 'other'
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INT NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at);

-- Shared by every user: a normalized form label (plus its sorted options) and
-- the profile key the model named for it. Never a value.
CREATE TABLE IF NOT EXISTS autofill_label_cache (
    cache_key TEXT PRIMARY KEY,                       -- sha256 of the normalized label and options
    label TEXT NOT NULL,                              -- the normalized label, for inspection
    field_key TEXT NOT NULL,
    shape TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_ok_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- Today's estimated spend across every user (src/saas/caps.ts).
CREATE INDEX IF NOT EXISTS idx_ai_requests_created ON ai_requests(created_at);
