-- 0075_company_logos: durable cache for public GET /v1/logos/:company (src/logos.ts).
-- company_key is normalized lower(trim(company)), matching followed_companies.company_key and idx_jobs_active_company.
-- not_found = true acts as a negative cache for 30 days. Additive and idempotent.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS company_logos (
    company_key VARCHAR(120) PRIMARY KEY,
    content_type VARCHAR(64),
    bytes BYTEA,
    fetched_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    not_found BOOLEAN NOT NULL DEFAULT FALSE
);
