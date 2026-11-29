-- 0076_company_domains: domain overrides/seeds for company logo resolution (src/logos.ts).
-- company_key is normalized lower(trim(company)), matching company_logos.company_key and followed_companies.company_key.
-- source indicates where the mapping came from (e.g. 'manual', 'curated', 'prefetch', 'ats'). Additive and idempotent.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS company_domains (
    company_key VARCHAR(120) PRIMARY KEY,
    domain TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
