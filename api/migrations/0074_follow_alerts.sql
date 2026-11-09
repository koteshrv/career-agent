-- 0074_follow_alerts: followed companies and saved-search alerts (src/saas/follows.ts, src/saas/followAlerts.ts).
-- Lists are for every plan; Telegram push for new jobs is Pro-only (the instant-alerts tick in src/saas/alerts.ts).
-- last_checked_at is the tick's watermark (only jobs created after it are looked at, via the created_at index);
-- last_seen_at is "when the user last looked", the base of the new-since-I-looked count. No FK to jobs, no PII beyond
-- the company name / search the user typed. Additive and idempotent.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS followed_companies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    company_key VARCHAR(120) NOT NULL,          -- lower(trim(company)): what idx_jobs_active_company is keyed on
    company_name VARCHAR(120) NOT NULL,
    push BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_checked_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, company_key)
);
CREATE INDEX IF NOT EXISTS idx_followed_companies_push ON followed_companies (user_id) WHERE push;
CREATE TABLE IF NOT EXISTS search_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(80),
    params JSONB NOT NULL,                      -- same keys as saved_searches.params
    push BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_checked_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_search_alerts_user ON search_alerts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_search_alerts_push ON search_alerts (user_id) WHERE push;
