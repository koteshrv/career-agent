-- PostgreSQL Schema for Public Career-Agent API
--
-- This is the schema of a fresh install and always includes every file under
-- migrations/. It is applied automatically on first boot (src/migrate.ts);
-- there is no need to load it by hand. A schema change needs both an edit
-- here and a new migrations/NNNN_*.sql for databases that already exist.

-- 1. Telemetry & Reputation Registry for Scraping Nodes
CREATE TABLE IF NOT EXISTS client_nodes (
    node_id UUID PRIMARY KEY,
    app_type VARCHAR(16) NOT NULL,                    -- 'docker', 'cli', 'desktop', 'chrome_extension'
    app_version VARCHAR(32) NOT NULL,                 -- e.g. '1.4.2'
    os VARCHAR(16),                                   -- 'linux', 'darwin', 'windows'
    arch VARCHAR(16),                                 -- 'x86_64', 'aarch64'
    python_version VARCHAR(16),
    country_code VARCHAR(2),                          -- Inferred from CF-IPCountry
    ip_hash VARCHAR(64) NOT NULL,
    total_jobs_pushed INT DEFAULT 0,
    total_jobs_pulled INT DEFAULT 0,
    trust_score NUMERIC(4, 3) DEFAULT 1.000,          -- 0.000 to 1.000
    is_quarantined BOOLEAN DEFAULT FALSE,
    last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_client_nodes_last_seen ON client_nodes(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_nodes_ip_hash ON client_nodes(ip_hash);

-- 2. Core Canonical Jobs Table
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
    uploader_node_id UUID REFERENCES client_nodes(node_id) ON DELETE SET NULL,
    uploader_ip_hash VARCHAR(64),                     -- HMAC-SHA256 of the client IP, keyed by IP_SALT
    is_flagged BOOLEAN DEFAULT FALSE,                 -- Hidden from search after community reports, pending admin review
    -- What GET /v1/jobs?q= searches: title, company, the AI summary and the raw
    -- posting. Each text is cut at 100,000 characters: a tsvector cannot exceed 1 MB.
    search_tsv tsvector GENERATED ALWAYS AS (
        to_tsvector('english',
            coalesce(title, '') || ' ' || coalesce(company, '') || ' ' ||
            left(coalesce(cleaned_description, ''), 100000) || ' ' ||
            left(coalesce(raw_description, ''), 100000))
        || jsonb_to_tsvector('english', coalesce(structured_metadata, '{}'::jsonb), '["string"]')
    ) STORED
);

CREATE INDEX IF NOT EXISTS idx_jobs_fingerprint ON jobs(job_fingerprint);
CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_provider ON jobs(ats_provider);
CREATE INDEX IF NOT EXISTS idx_jobs_workplace_country ON jobs(workplace_type, country_code);
CREATE INDEX IF NOT EXISTS idx_jobs_status_active ON jobs(status) WHERE status = 'active' AND is_flagged = FALSE;
CREATE INDEX IF NOT EXISTS idx_jobs_search_tsv ON jobs USING GIN (search_tsv);

-- 3. Community Reporting & Moderation
CREATE TABLE IF NOT EXISTS job_reports (
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    reporter_ip_hash VARCHAR(64) NOT NULL,
    reason VARCHAR(32) NOT NULL,                      -- 'dead_link', 'already_closed', 'spam_or_scam', 'incorrect_metadata'
    details TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (job_id, reporter_ip_hash)
);

CREATE INDEX IF NOT EXISTS idx_job_reports_job ON job_reports(job_id);

-- 4. Allowed ATS Domains (Whitelist)
CREATE TABLE IF NOT EXISTS allowed_domains (
    domain TEXT PRIMARY KEY,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO allowed_domains (domain) VALUES 
    ('myworkdayjobs.com'),
    ('greenhouse.io'),
    ('lever.co'),
    ('ashbyhq.com'),
    ('workable.com'),
    ('smartrecruiters.com'),
    ('icims.com'),
    ('oraclecloud.com'),
    ('gem.com'),
    ('mokahr.com'),
    ('amazon.jobs'),
    ('ibm.com'),
    ('bytedance.com'),
    ('tcsapps.com'),
    ('techmahindra.com'),
    ('capgemini.com'),
    ('allianz.com'),
    ('bmwgroup.com'),
    ('volkswagen-group.com'),
    ('infosys.com'),
    ('airbnb.com'),
    ('cognizant.com'),
    ('mastercard.com'),
    ('wipro.com'),
    ('coreweave.com'),
    ('databricks.com'),
    ('apple.com'),
    ('deloitte.com'),
    ('stability.ai'),
    ('stripe.com'),
    ('sumup.com'),
    ('accenture.com'),
    ('google.com'),
    ('scandit.com')
ON CONFLICT DO NOTHING;

-- 5. Staging Queue for Community & Extension Submissions
CREATE TABLE IF NOT EXISTS job_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_fingerprint VARCHAR(64) UNIQUE NOT NULL,
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    location TEXT,
    country_code VARCHAR(2),
    workplace_type VARCHAR(16) DEFAULT 'onsite',
    ats_provider VARCHAR(32),
    raw_description TEXT,
    cleaned_description TEXT,
    structured_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    submitter_ip_hash VARCHAR(64) NOT NULL,
    submitter_node_id UUID REFERENCES client_nodes(node_id) ON DELETE SET NULL,
    submission_count INT DEFAULT 1,
    status VARCHAR(16) DEFAULT 'pending',          -- 'pending', 'verified', 'rejected'
    last_submitted_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_job_submissions_status ON job_submissions(status);
CREATE INDEX IF NOT EXISTS idx_job_submissions_fingerprint ON job_submissions(job_fingerprint);
CREATE INDEX IF NOT EXISTS idx_job_submissions_country ON job_submissions(country_code);

-- 6. Anonymous Candidate Funnel Telemetry
CREATE TABLE IF NOT EXISTS hiring_telemetry (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_fingerprint VARCHAR(64) NOT NULL,
    company_slug VARCHAR(128) NOT NULL,
    applied_at TIMESTAMP WITH TIME ZONE NOT NULL,
    response_at TIMESTAMP WITH TIME ZONE,
    outcome VARCHAR(32) NOT NULL,                      -- 'INTERVIEW', 'REJECTED', 'OFFER', 'GHOSTED'
    days_to_response NUMERIC(5, 1),
    reporter_hash VARCHAR(64) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_telemetry_fingerprint ON hiring_telemetry(job_fingerprint);
CREATE INDEX IF NOT EXISTS idx_telemetry_company ON hiring_telemetry(company_slug);
CREATE INDEX IF NOT EXISTS idx_telemetry_applied_at ON hiring_telemetry(applied_at DESC);
-- One report per reporter per job; a repeat report updates the earlier row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_telemetry_reporter_job ON hiring_telemetry(reporter_hash, job_fingerprint);

-- 7. Aggregated Company Intelligence
CREATE TABLE IF NOT EXISTS company_intelligence (
    company_slug VARCHAR(128) PRIMARY KEY,
    company_name TEXT NOT NULL,
    total_applications INT DEFAULT 0,
    interview_count INT DEFAULT 0,
    rejection_count INT DEFAULT 0,
    ghost_score FLOAT DEFAULT 0.0,                    -- 0.0 (active response) to 1.0 (pure ghost)
    median_response_days NUMERIC(5, 1),
    friction_category VARCHAR(32) DEFAULT 'low',      -- 'low' (Ashby/Lever), 'high' (Workday/Taleo)
    sample_questions JSONB DEFAULT '[]'::jsonb,
    last_updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 8. Discovered ATS Career Boards Queue
CREATE TABLE IF NOT EXISTS discovered_boards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ats_url TEXT UNIQUE NOT NULL,
    provider VARCHAR(32) NOT NULL,
    discovered_by_hash VARCHAR(64),
    status VARCHAR(32) DEFAULT 'PENDING_VERIFY',      -- 'PENDING_VERIFY', 'ACTIVE', 'DEAD'
    first_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_discovered_boards_status ON discovered_boards(status);

