-- Migration: 0006_canonical_registry_and_telemetry.sql
-- Upgrades jobs table to support canonical fingerprinting, rich metadata, consensus, and client telemetry.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Create client_nodes table if it doesn't exist
CREATE TABLE IF NOT EXISTS client_nodes (
    node_id UUID PRIMARY KEY,
    app_type VARCHAR(16) NOT NULL,
    app_version VARCHAR(32) NOT NULL,
    os VARCHAR(16),
    arch VARCHAR(16),
    python_version VARCHAR(16),
    country_code VARCHAR(2),
    ip_hash VARCHAR(64) NOT NULL,
    total_jobs_pushed INT DEFAULT 0,
    total_jobs_pulled INT DEFAULT 0,
    trust_score NUMERIC(4, 3) DEFAULT 1.000,
    is_quarantined BOOLEAN DEFAULT FALSE,
    last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_client_nodes_last_seen ON client_nodes(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_nodes_ip_hash ON client_nodes(ip_hash);

-- 2. Add new columns to jobs table
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS job_fingerprint VARCHAR(64);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS apply_url TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS ats_provider VARCHAR(32);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS external_job_id TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS workplace_type VARCHAR(16) DEFAULT 'onsite';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS country_code VARCHAR(2);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS employment_type VARCHAR(16) DEFAULT 'full_time';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS status VARCHAR(16) DEFAULT 'active';
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS raw_description TEXT;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64);
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS structured_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS verification_count INT DEFAULT 1;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS posted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS uploader_node_id UUID REFERENCES client_nodes(node_id) ON DELETE SET NULL;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS uploader_ip_hash VARCHAR(64);

-- 3. Backfill job_fingerprint for existing records if null
UPDATE jobs 
SET job_fingerprint = encode(digest(trim(url) || '|' || lower(trim(title)), 'sha256'), 'hex')
WHERE job_fingerprint IS NULL;

-- 4. Set job_fingerprint as NOT NULL and UNIQUE
ALTER TABLE jobs ALTER COLUMN job_fingerprint SET NOT NULL;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'jobs_job_fingerprint_key'
    ) THEN
        ALTER TABLE jobs ADD CONSTRAINT jobs_job_fingerprint_key UNIQUE (job_fingerprint);
    END IF;
END $$;

-- 5. Drop old unique constraint on url if present (job_fingerprint is the primary canonical constraint)
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_url_key;

-- 6. Migrate job_reports column reporter_ip to reporter_ip_hash if needed
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'job_reports' AND column_name = 'reporter_ip'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'job_reports' AND column_name = 'reporter_ip_hash'
    ) THEN
        ALTER TABLE job_reports RENAME COLUMN reporter_ip TO reporter_ip_hash;
    END IF;
END $$;

ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS details TEXT;

-- 7. Add indexes
CREATE INDEX IF NOT EXISTS idx_jobs_fingerprint ON jobs(job_fingerprint);
CREATE INDEX IF NOT EXISTS idx_jobs_provider ON jobs(ats_provider);
CREATE INDEX IF NOT EXISTS idx_jobs_workplace_country ON jobs(workplace_type, country_code);
CREATE INDEX IF NOT EXISTS idx_jobs_status_active ON jobs(status) WHERE status = 'active' AND is_flagged = FALSE;

COMMIT;

