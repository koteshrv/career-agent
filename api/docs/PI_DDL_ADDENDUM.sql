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

-- 0077_company_key: DDL does not replicate. Functions then index (CONCURRENTLY on live Pi; already applied by hand on primary and Pi).


CREATE OR REPLACE FUNCTION company_base_tagged(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p.tag IS NOT NULL AND p.base <> '' AND (
           p.tag = '' OR p.tag ~ '[./]|^[a-z0-9]+([-_][a-z0-9]+)+$|^[a-z]{0,3}_?[0-9]{3,}$|careers?|postings?|portfolio|external|\y(jobs|portal|internal|experienced)\y'
           OR p.a = p.b
           OR (length(p.b) >= 3 AND starts_with(p.a, p.b))
           OR (length(p.a) >= 3 AND starts_with(p.b, p.a))
           OR (length(p.b) >= 2 AND p.b = regexp_replace(regexp_replace(lower(p.base), '^[^a-z0-9]+', ''), '([a-z0-9])[a-z0-9]*[^a-z0-9]*', '\1', 'g'))
         ) THEN p.base ELSE p.fullname END
  FROM (
    SELECT f.fullname, btrim(left(f.fullname, length(f.fullname) - length(t.rawtag) - 2)) AS base, lower(btrim(t.rawtag)) AS tag,
           regexp_replace(lower(left(f.fullname, length(f.fullname) - length(t.rawtag) - 2)), '[^a-z0-9]', '', 'g') AS a,
           regexp_replace(lower(t.rawtag), '[^a-z0-9]', '', 'g') AS b
    FROM (SELECT btrim(c) AS fullname) f
    LEFT JOIN LATERAL (SELECT substring(f.fullname from '\(([^()]*)\)$') AS rawtag) t ON true
  ) p
$$;

-- Only a name ending in ')' can carry a tag: the other nine in ten skip the regexes.
CREATE OR REPLACE FUNCTION company_base(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN right(btrim(c), 1) = ')' THEN company_base_tagged(c) ELSE btrim(c) END
$$;

CREATE OR REPLACE FUNCTION company_key(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(company_base(c))
$$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_active_company_key ON jobs (company_key(company), posted_at DESC NULLS LAST, created_at DESC)
  INCLUDE (company, id, hidden_reason, country_code) WHERE status = 'active' AND is_flagged = false;


-- 0079_company_logo_overrides: direct image URL overrides for company logos. Additive and idempotent.
CREATE TABLE IF NOT EXISTS company_logo_overrides (
    company_key VARCHAR(120) PRIMARY KEY,
    image_url TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO company_logo_overrides (company_key, image_url)
VALUES
    ('bajaj finserv', 'https://upload.wikimedia.org/wikipedia/commons/9/99/Bajaj_Finserv_Logo.svg'),
    ('bajaj finserv limited', 'https://upload.wikimedia.org/wikipedia/commons/9/99/Bajaj_Finserv_Logo.svg'),
    ('larsen & toubro', 'https://upload.wikimedia.org/wikipedia/commons/e/e5/L%26T.png'),
    ('l&t', 'https://upload.wikimedia.org/wikipedia/commons/e/e5/L%26T.png'),
    ('macy''s', 'https://upload.wikimedia.org/wikipedia/commons/a/a2/Macys_logo.svg'),
    ('macys', 'https://upload.wikimedia.org/wikipedia/commons/a/a2/Macys_logo.svg'),
    ('equitas', 'https://upload.wikimedia.org/wikipedia/commons/5/55/Equitas-logo.png'),
    ('equitas small finance bank', 'https://upload.wikimedia.org/wikipedia/commons/5/55/Equitas-logo.png')
ON CONFLICT (company_key) DO UPDATE SET image_url = EXCLUDED.image_url;
-- 0078: location trigram index
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_location_trgm ON jobs USING gin (location gin_trgm_ops);

-- 0079: visible sort index with country_code
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_visible_country_sort ON jobs (country_code, (COALESCE(posted_at, created_at)) DESC NULLS LAST)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;

-- 0081_user_rank_scores: stored per-user rank scores (primary-written; create on the Pi first only if the publication is FOR ALL TABLES).
-- Both tables are new and empty, so the indexes are instant; if you ever build them on a filled table use CREATE INDEX CONCURRENTLY.
CREATE TABLE IF NOT EXISTS user_rank_scores (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    version INT NOT NULL,
    base SMALLINT NOT NULL,
    sim REAL,
    score SMALLINT NOT NULL,
    PRIMARY KEY (user_id, version, job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_rank_scores_top ON user_rank_scores (user_id, version, score DESC);
CREATE INDEX IF NOT EXISTS idx_user_rank_scores_job ON user_rank_scores (job_id);
CREATE TABLE IF NOT EXISTS user_rank_state (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile_hash TEXT NOT NULL, built_hash TEXT, version INT NOT NULL DEFAULT 0, build_version INT NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('idle', 'queued', 'building', 'ready', 'failed')),
    scanned INT NOT NULL DEFAULT 0, total_estimate INT,
    started_at TIMESTAMP WITH TIME ZONE, finished_at TIMESTAMP WITH TIME ZONE,
    scored_through TIMESTAMP WITH TIME ZONE, scored_through_id UUID,
    run_after TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), attempts INT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), forced_at TIMESTAMP WITH TIME ZONE,
    error TEXT, updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_rank_state_run ON user_rank_state (run_after) WHERE state IN ('queued', 'building', 'failed');

-- 0082: listed jobs without cities, for the city filter's "No city listed" arm (cities IS NULL)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_visible_nocity ON jobs (country_code)
  WHERE cities IS NULL AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL;

-- 0084: product_events (apply on the Pi first; add to the publication only if the admin reads need the replica)
CREATE TABLE IF NOT EXISTS product_events (
    id BIGSERIAL PRIMARY KEY,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    props JSONB NOT NULL DEFAULT '{}',
    route TEXT,
    status INT
);
CREATE INDEX IF NOT EXISTS idx_product_events_at ON product_events (at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_user ON product_events (user_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_name ON product_events (name, at DESC);

-- 0086: step 1 typed search index on title + company + skills
CREATE OR REPLACE FUNCTION step1_tsv(title text, company text, skills text[])
RETURNS tsvector AS $$
  SELECT to_tsvector('english', coalesce(title, '') || ' ' || coalesce(company, '') || ' ' || array_to_string(coalesce(skills, '{}'), ' '))
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_jobs_step1_tsv ON jobs USING gin (step1_tsv(title, company, skills))
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
