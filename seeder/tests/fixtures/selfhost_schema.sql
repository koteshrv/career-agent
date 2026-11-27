-- Throwaway schema for the self-host crawler tests (tests/test_selfhost.py). NOT the real schema: the API owns all DDL
-- (career-agent-api schema.selfhost.sql). The selfhost_* tables are the contract's (SELFHOST_CONTRACT.md section 5);
-- the jobs table, its triggers and promoted/generated columns are copied from career-agent-api schema.sql at origin/main
-- d8eba77 (uploader_node_id's foreign key to client_nodes dropped). Re-copy when that DDL changes.

CREATE TABLE IF NOT EXISTS selfhost_catalog (id text PRIMARY KEY, company text NOT NULL, provider text, domain text, country text,
    url text, api text, extra jsonb NOT NULL DEFAULT '{}'::jsonb, source text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS selfhost_boards (catalog_id text PRIMARY KEY, selected boolean NOT NULL DEFAULT true,
    custom boolean NOT NULL DEFAULT false, added_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS selfhost_crawl_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), board_ids text[],
    requested_at timestamptz NOT NULL DEFAULT now(), claimed_at timestamptz);
CREATE TABLE IF NOT EXISTS selfhost_crawl_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz, boards int NOT NULL DEFAULT 0, jobs_seen int NOT NULL DEFAULT 0, jobs_new int NOT NULL DEFAULT 0,
    jobs_expired int NOT NULL DEFAULT 0, errors jsonb NOT NULL DEFAULT '[]'::jsonb);
CREATE TABLE IF NOT EXISTS selfhost_state (key text PRIMARY KEY, value jsonb);

CREATE TABLE IF NOT EXISTS jobs (
    id UUID PRIMARY KEY,
    job_fingerprint VARCHAR(64) UNIQUE NOT NULL,      -- SHA256(canonical_url); rule in src/app.ts canonicalizeJobUrl
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    location TEXT,
    url TEXT NOT NULL,
    apply_url TEXT,                                   -- Direct apply form deep-link
    ats_provider VARCHAR(32),                         -- 'greenhouse', 'workday', 'lever', etc.
    external_job_id TEXT,                             -- ATS Requisition ID
    workplace_type VARCHAR(16) DEFAULT 'onsite',      -- 'remote', 'hybrid', 'onsite'
    country_code VARCHAR(2),                          -- ISO 3166-1 alpha-2
    employment_type VARCHAR(16) DEFAULT 'full_time',  -- 'full_time', 'contract', 'internship'
    status VARCHAR(16) DEFAULT 'active',              -- 'active', 'expired', 'archived'
    raw_description TEXT,                             -- Markdown/Plaintext (<= 64KB)
    cleaned_description TEXT,                         -- AI-extracted clean Markdown summary (<= 64KB)
    content_hash VARCHAR(64),                         -- SHA256(raw_description)
    structured_metadata JSONB NOT NULL DEFAULT '{}'::jsonb, -- Validated AI attributes (<= 16KB)
    verification_count INT DEFAULT 1,                 -- Consensus counter
    posted_at TIMESTAMP WITH TIME ZONE,               -- Upstream publication date
    last_verified_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    uploader_node_id UUID,
    uploader_ip_hash VARCHAR(64),                     -- HMAC-SHA256 of the client IP, keyed by IP_SALT
    is_flagged BOOLEAN DEFAULT FALSE,                 -- Hidden from search after community reports, pending admin review
    -- What GET /v1/jobs?q= searches: title, company, the AI summary and the raw
    -- posting. Kept by the jobs_before_write trigger (0020) at the end of this file.
    search_tsv tsvector
);

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP;
-- 0020: search_tsv (each text cut at 100,000 characters: a tsvector cannot exceed
-- 1 MB) and updated_at are set by one trigger rather than a STORED generated
-- column: on Postgres 16 any BEFORE UPDATE row trigger forces a generated column
-- to be recomputed on every UPDATE, even one touching only last_verified_at.
CREATE OR REPLACE FUNCTION jobs_before_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- 0019's rule: only what a self-hosted copy stores bumps updated_at. A re-verification
    -- (last_verified_at, verification_count) stops here, without touching search_tsv.
    IF (NEW.status, NEW.is_flagged, NEW.company, NEW.title, NEW.location, NEW.url, NEW.apply_url,
        NEW.workplace_type, NEW.country_code, NEW.raw_description, NEW.cleaned_description,
        NEW.structured_metadata, NEW.posted_at)
       IS NOT DISTINCT FROM
       (OLD.status, OLD.is_flagged, OLD.company, OLD.title, OLD.location, OLD.url, OLD.apply_url,
        OLD.workplace_type, OLD.country_code, OLD.raw_description, OLD.cleaned_description,
        OLD.structured_metadata, OLD.posted_at)
    THEN
      RETURN NEW;
    END IF;
    NEW.updated_at := CURRENT_TIMESTAMP;
    -- search_tsv is built from these alone (all of them are in the list above).
    IF (NEW.title, NEW.company, NEW.cleaned_description, NEW.raw_description, NEW.structured_metadata)
       IS NOT DISTINCT FROM
       (OLD.title, OLD.company, OLD.cleaned_description, OLD.raw_description, OLD.structured_metadata)
    THEN
      RETURN NEW;
    END IF;
  END IF;
  -- Must stay identical to 0011's generated expression: rows written before 0020 hold its output.
  NEW.search_tsv :=
      to_tsvector('english',
          coalesce(NEW.title, '') || ' ' || coalesce(NEW.company, '') || ' ' ||
          left(coalesce(NEW.cleaned_description, ''), 100000) || ' ' ||
          left(coalesce(NEW.raw_description, ''), 100000))
      || jsonb_to_tsvector('english', coalesce(NEW.structured_metadata, '{}'::jsonb), '["string"]');
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS jobs_before_write ON jobs;
CREATE TRIGGER jobs_before_write BEFORE INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_before_write();

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS core_title text,
  ADD COLUMN IF NOT EXISTS job_category text,
  ADD COLUMN IF NOT EXISTS seniority text,
  ADD COLUMN IF NOT EXISTS yoe_min int,
  ADD COLUMN IF NOT EXISTS yoe_max int,
  ADD COLUMN IF NOT EXISTS skills text[],
  ADD COLUMN IF NOT EXISTS cities text[];

-- One definition, used by the trigger and the backfill so they cannot disagree.
-- Text only when the JSON value is a string; ints only when it is a number in 0..100 (a wild value
-- must not make an INSERT fail); lists keep string elements only; empty lists become NULL.
CREATE OR REPLACE FUNCTION jobs_promoted_cols(m jsonb)
RETURNS TABLE (core_title text, job_category text, seniority text, yoe_min int, yoe_max int, skills text[], cities text[])
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT
    CASE WHEN jsonb_typeof(m->'core_title') = 'string' THEN m->>'core_title' END,
    CASE WHEN jsonb_typeof(m->'job_category') = 'string' THEN m->>'job_category' END,
    CASE WHEN jsonb_typeof(m->'seniority') = 'string' THEN m->>'seniority' END,
    CASE WHEN jsonb_typeof(m->'yoe_min') = 'number' AND (m->>'yoe_min')::numeric BETWEEN 0 AND 100
         THEN round((m->>'yoe_min')::numeric)::int END,
    CASE WHEN jsonb_typeof(m->'yoe_max') = 'number' AND (m->>'yoe_max')::numeric BETWEEN 0 AND 100
         THEN round((m->>'yoe_max')::numeric)::int END,
    (SELECT array_agg(DISTINCT s ORDER BY s) FROM (
       SELECT lower(btrim(e.v #>> '{}')) AS s
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m->'tech_stack') = 'array' THEN m->'tech_stack' ELSE '[]' END) e(v)
        WHERE jsonb_typeof(e.v) = 'string'
       UNION ALL
       SELECT lower(btrim(e.v #>> '{}'))
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m->'required_skills') = 'array' THEN m->'required_skills' ELSE '[]' END) e(v)
        WHERE jsonb_typeof(e.v) = 'string') x WHERE s <> ''),
    (SELECT array_agg(c.v #>> '{}' ORDER BY c.n)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m->'cities') = 'array' THEN m->'cities' ELSE '[]' END)
            WITH ORDINALITY c(v, n)
      WHERE jsonb_typeof(c.v) = 'string' AND btrim(c.v #>> '{}') <> '')
$$;

CREATE OR REPLACE FUNCTION jobs_promote_cols() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.structured_metadata IS NOT DISTINCT FROM OLD.structured_metadata THEN
    RETURN NEW;
  END IF;
  SELECT p.core_title, p.job_category, p.seniority, p.yoe_min, p.yoe_max, p.skills, p.cities
    INTO NEW.core_title, NEW.job_category, NEW.seniority, NEW.yoe_min, NEW.yoe_max, NEW.skills, NEW.cities
    FROM jobs_promoted_cols(NEW.structured_metadata) p;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS jobs_promote_cols ON jobs;
CREATE TRIGGER jobs_promote_cols BEFORE INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_promote_cols();

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS group_id text;
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS hidden_reason text GENERATED ALWAYS AS (structured_metadata->>'hidden_reason') STORED,
  ADD COLUMN IF NOT EXISTS apply_process text GENERATED ALWAYS AS (structured_metadata->>'apply_process') STORED,
  ADD COLUMN IF NOT EXISTS source text GENERATED ALWAYS AS (structured_metadata->>'source') STORED,
  ADD COLUMN IF NOT EXISTS source_url text GENERATED ALWAYS AS (structured_metadata->>'source_url') STORED;
