-- Migration: 0007_job_submissions_staging.sql
-- Creates staging queue for crowdsourced job submissions from Chrome extension and self-hosted scouts.

BEGIN;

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
    status VARCHAR(16) DEFAULT 'pending',
    last_submitted_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE job_submissions ADD COLUMN IF NOT EXISTS country_code VARCHAR(2);

CREATE INDEX IF NOT EXISTS idx_job_submissions_status ON job_submissions(status);
CREATE INDEX IF NOT EXISTS idx_job_submissions_fingerprint ON job_submissions(job_fingerprint);
CREATE INDEX IF NOT EXISTS idx_job_submissions_country ON job_submissions(country_code);

COMMIT;
