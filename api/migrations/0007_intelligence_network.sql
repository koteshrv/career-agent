-- Migration 0007: Processed Intelligence Network & Telemetry Tables
-- Adds hiring telemetry, company intelligence, discovered ATS boards, and community OAuth tokens.

-- 1. Anonymous Candidate Funnel Telemetry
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

-- 2. Aggregated Company Intelligence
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

-- 3. Discovered ATS Career Boards Queue
CREATE TABLE IF NOT EXISTS discovered_boards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ats_url TEXT UNIQUE NOT NULL,
    provider VARCHAR(32) NOT NULL,
    discovered_by_hash VARCHAR(64),
    status VARCHAR(32) DEFAULT 'PENDING_VERIFY',      -- 'PENDING_VERIFY', 'ACTIVE', 'DEAD'
    first_seen_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_discovered_boards_status ON discovered_boards(status);

-- 4. Community Authentication & Search Quota Tokens
CREATE TABLE IF NOT EXISTS community_tokens (
    token_hash VARCHAR(64) PRIMARY KEY,
    github_user_id BIGINT UNIQUE NOT NULL,
    github_username VARCHAR(100) NOT NULL,
    daily_quota INT DEFAULT 100,
    requests_today INT DEFAULT 0,
    quota_reset_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
