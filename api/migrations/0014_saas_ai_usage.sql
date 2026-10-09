-- 0014: AI credit metering and the AI request log (contract sections 6 and 7).

-- Credits used per user per monthly credit period. The single conditional
-- upsert in src/saas/credits.ts reserve() is what stops overspending.
CREATE TABLE IF NOT EXISTS ai_credit_usage (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    credits_used INT NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
    PRIMARY KEY (user_id, period_start)
);

-- One 'reserve' row and at most one 'refund' row per request: makes reserve
-- and refund idempotent per request id.
CREATE TABLE IF NOT EXISTS credit_ledger (
    id BIGSERIAL PRIMARY KEY,
    request_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    delta INT NOT NULL,
    reason VARCHAR(16) NOT NULL CHECK (reason IN ('reserve', 'refund')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (request_id, reason)
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger(user_id, created_at DESC);

-- Metadata only: never the prompt, profile, resume or model output.
CREATE TABLE IF NOT EXISTS ai_requests (
    id UUID PRIMARY KEY,                              -- the request id used in credit_ledger
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    feature VARCHAR(32) NOT NULL,
    model TEXT,
    credits INT NOT NULL DEFAULT 0,                   -- credits actually billed
    tokens_in INT,
    tokens_out INT,
    cost_usd NUMERIC(12, 6),
    status VARCHAR(16) NOT NULL,                      -- 'ok', 'upstream_error', 'bad_output'
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_requests_user ON ai_requests(user_id, created_at DESC);
