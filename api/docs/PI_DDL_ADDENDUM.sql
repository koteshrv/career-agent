-- Pi (logical replica): DDL does not replicate, so run this by hand on the Pi BEFORE the primary gets migration 0061,
-- then add the new table to the publication on the primary (the replica needs the table to exist first).
-- Same statements as migrations/0061_autofill_rules.sql. Idempotent.
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT '';
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS ftype TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS autofill_label_seen (
    cache_key TEXT NOT NULL REFERENCES autofill_label_cache(cache_key) ON DELETE CASCADE,
    user_hash TEXT NOT NULL,
    seen INT NOT NULL DEFAULT 1,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cache_key, user_hash)
);
-- On the primary, only if the publication is not FOR ALL TABLES:
--   ALTER PUBLICATION <name> ADD TABLE autofill_label_seen;
--   ALTER SUBSCRIPTION <name> REFRESH PUBLICATION;   -- on the Pi
-- autofill_label_cache and autofill_reports already replicate; new columns on the cache need the Pi columns first (above).

-- 0072_alerts_last_alert_at:
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS last_alert_at TIMESTAMP WITH TIME ZONE;


-- 0074_follow_alerts: user-private tables, read and written on the primary only. Create them on the Pi only if the
-- publication is FOR ALL TABLES (then the subscriber needs them to exist); otherwise skip. Same statements as the migration.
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

-- 0075_company_logos: public logo cache. Additive and idempotent.
CREATE TABLE IF NOT EXISTS company_logos (
    company_key VARCHAR(120) PRIMARY KEY,
    content_type VARCHAR(64),
    bytes BYTEA,
    fetched_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    not_found BOOLEAN NOT NULL DEFAULT FALSE
);

-- 0076_company_domains: domain overrides/seeds for company logo resolution. Additive and idempotent.
CREATE TABLE IF NOT EXISTS company_domains (
    company_key VARCHAR(120) PRIMARY KEY,
    domain TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 0073_drop_redundant_jobs_indexes: DDL does not replicate, so drop these on the Pi too (already done on the live Pi).
DROP INDEX IF EXISTS idx_jobs_fingerprint;
DROP INDEX IF EXISTS idx_jobs_status_active;
