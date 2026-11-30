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
    -- posting. Kept by the jobs_before_write trigger (0020) at the end of this file.
    search_tsv tsvector
);

CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
-- GET /v1/jobs?company= (LOWER(company) LIKE '%term%').
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_jobs_company_trgm ON jobs USING gin (LOWER(company) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_jobs_provider ON jobs(ats_provider);
CREATE INDEX IF NOT EXISTS idx_jobs_workplace_country ON jobs(workplace_type, country_code);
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


-- 0012_saas_accounts
-- SaaS accounts: users, their OAuth identities, sessions and email sign-in
-- codes. Deleting a user removes identities and sessions with it; billing and
-- usage tables decide their own ON DELETE behaviour.
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL CHECK (email = lower(email)),
    name TEXT,
    avatar_url TEXT,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    sign_in_method TEXT CHECK (sign_in_method IN ('email', 'google', 'github')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMP WITH TIME ZONE,
    -- 0070: bumped on sign-out, which revokes the extension tokens signed with the old value.
    ext_epoch INTEGER NOT NULL DEFAULT 0,
    -- 0028: set with deleted_at; the original address, encrypted (email itself becomes deleted+<id>@invalid).
    deleted_email BYTEA,
    -- 0097: first-touch attribution sent at sign-up (src/saas/attribution.ts); NULL = unknown.
    signup_source TEXT,
    signup_medium TEXT,
    signup_campaign TEXT,
    signup_landing TEXT
);

CREATE TABLE IF NOT EXISTS user_identities (
    provider TEXT NOT NULL,
    provider_user_id TEXT NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id);

-- id is sha256(hex) of the cookie value; the raw token is never stored.
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    user_agent TEXT,
    ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- One live code per address; a new start replaces it. code_hash is an HMAC
-- of the code, never the code itself.
CREATE TABLE IF NOT EXISTS email_codes (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_email_codes_created ON email_codes(created_at);

-- 0013_saas_billing
-- SaaS billing: the server's price table, subscriptions, invoices and the
-- webhook idempotency log. Prices are in major units (299 = ₹299).
CREATE TABLE IF NOT EXISTS billing_prices (
    plan TEXT NOT NULL,
    interval TEXT NOT NULL CHECK (interval IN ('month', 'year')),
    currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
    amount INT NOT NULL,
    PRIMARY KEY (plan, interval, currency)
);
INSERT INTO billing_prices (plan, interval, currency, amount) VALUES
    ('pro', 'month', 'INR', 299),
    ('pro', 'year', 'INR', 2990),
    ('pro', 'month', 'USD', 9),
    ('pro', 'year', 'USD', 90)
ON CONFLICT DO NOTHING;

-- One row per provider subscription. A checkout creates the row in status
-- 'created'; confirm or the activation webhook moves it on. user_id is
-- detached (NULL) when the account is deleted so payment records survive.
CREATE TABLE IF NOT EXISTS subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    provider TEXT NOT NULL,
    provider_subscription_id TEXT NOT NULL UNIQUE,
    plan TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('created', 'active', 'past_due', 'canceled')),
    interval TEXT NOT NULL,
    currency TEXT NOT NULL,
    amount INT NOT NULL,
    current_period_start TIMESTAMP WITH TIME ZONE,
    current_period_end TIMESTAMP WITH TIME ZONE,
    cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
    -- 0022: a one-time payment (a Razorpay order id above), no auto-renew.
    once BOOLEAN NOT NULL DEFAULT FALSE,
    -- 0023: the plan a scheduled switch moved to at current_period_end (older rows only; one paid plan since 0067).
    next_plan TEXT,
    -- 0095: AI credits a month the pass was sold with (credits.ts CREDITS_PRO); NULL = bought before, its plan's legacy value.
    credits INT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id, updated_at DESC);

-- Kept after account deletion (payment records), detached from the user.
CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,                      -- provider invoice id, else payment id
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
    provider TEXT NOT NULL,
    amount NUMERIC(12, 2) NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL,
    url TEXT,
    issued_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    payment_id TEXT                           -- 0023: the Razorpay payment, for refunds
);
CREATE INDEX IF NOT EXISTS idx_invoices_user ON invoices(user_id, issued_at DESC);

-- A duplicate insert means the event was already processed. Purge after 90 days.
CREATE TABLE IF NOT EXISTS webhook_events (
    provider TEXT NOT NULL,
    id TEXT NOT NULL,
    type TEXT NOT NULL,
    received_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (provider, id)
);

-- 0014_saas_ai_usage

-- Credits used per user per monthly credit period. The single conditional
-- upsert in src/saas/credits.ts reserve() is what stops overspending.
CREATE TABLE IF NOT EXISTS ai_credit_usage (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    credits_used INT NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
    PRIMARY KEY (user_id, period_start)
);

-- One 'reserve' row and at most one 'refund' row per request: makes reserve
-- and refund idempotent per request id.
CREATE TABLE IF NOT EXISTS credit_ledger (
    id BIGSERIAL PRIMARY KEY,
    request_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    delta INT NOT NULL,
    reason VARCHAR(16) NOT NULL CHECK (reason IN ('reserve', 'refund')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (request_id, reason)
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger(user_id, created_at DESC);

-- 0021_ai_feature_allowances: units used per user, per monthly period, per allowance. Replaces the two tables above,
-- which stay only for rollbacks.
CREATE TABLE IF NOT EXISTS ai_allowance_usage (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    feature VARCHAR(32) NOT NULL,
    used INT NOT NULL DEFAULT 0 CHECK (used >= 0),
    PRIMARY KEY (user_id, period_start, feature)
);

-- 0022_ai_credit_pool_onetime: one weighted credit pool, in quarter-credits per user per monthly period. Replaces
-- ai_allowance_usage above, which stays only for rollbacks.
CREATE TABLE IF NOT EXISTS ai_credits_used (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    quarters INT NOT NULL DEFAULT 0 CHECK (quarters >= 0),
    PRIMARY KEY (user_id, period_start)
);

-- 0026_referrals: invite codes, referrals and bonus AI credits (src/saas/referrals.ts).
-- Each user's invite code, made the first time they open the invite card.
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE;

-- One row per referred account (a second claim is refused). status: 'rewarded' (both got bonus credits), 'capped'
-- (the referrer was over REFERRAL_MONTHLY_CAP: recorded, never rewarded) or 'rejected' (reason says which rule).
-- ip_hash: the referee's sign-up IP hash (HMAC, like sessions.ip_hash), for the self-farming check.
-- Deleting either account deletes the row; the other side keeps the bonus credits it was granted.
CREATE TABLE IF NOT EXISTS referrals (
    referee_user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    referrer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    rewarded_at TIMESTAMP WITH TIME ZONE,
    status TEXT NOT NULL CHECK (status IN ('rewarded', 'capped', 'rejected')),
    reason TEXT,
    ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_user_id, rewarded_at);

-- Credits on top of the monthly pool, in quarter-credits. reserve() spends the pool first, then these, earliest
-- expiry first; a refund puts them back.
CREATE TABLE IF NOT EXISTS ai_bonus_credits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quarters INT NOT NULL CHECK (quarters > 0),
    used_quarters INT NOT NULL DEFAULT 0 CHECK (used_quarters >= 0 AND used_quarters <= quarters),
    reason TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_bonus_credits_user ON ai_bonus_credits(user_id, expires_at);
-- 0090: one first-tailor bonus per account (src/saas/features.ts)
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_bonus_first_tailor ON ai_bonus_credits (user_id) WHERE reason = 'first_tailor_bonus';

-- Metadata only: never the prompt, profile, resume or model output.
CREATE TABLE IF NOT EXISTS ai_requests (
    id UUID PRIMARY KEY,                              -- the request id used in credit_ledger
    user_id UUID REFERENCES users(id) ON DELETE CASCADE, -- NULL: the embedding cron (0018)
    feature VARCHAR(32) NOT NULL,
    model TEXT,
    credits INT NOT NULL DEFAULT 0,                   -- credits actually billed
    tokens_in INT,
    tokens_out INT,
    cost_usd NUMERIC(12, 6),
    status VARCHAR(16) NOT NULL,                      -- 'ok', 'upstream_error', 'bad_output'
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_requests_user ON ai_requests(user_id, created_at DESC);

-- 0015_saas_matching
-- scores, daily digest) and node tokens for self-hosted installs.

-- The matching profile the cron scores against (src/saas/profile.ts).
CREATE TABLE IF NOT EXISTS user_profiles (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_alert_at TIMESTAMP WITH TIME ZONE
);

-- One score per user per job: the primary key is what keeps a re-run of
-- POST /v1/cron/match from scoring (and billing) a job twice.
CREATE TABLE IF NOT EXISTS user_job_scores (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    score INT NOT NULL CHECK (score BETWEEN 0 AND 100),
    reason TEXT,
    scored_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    emailed_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (user_id, job_id)
);
CREATE INDEX IF NOT EXISTS idx_user_job_scores_recent ON user_job_scores(user_id, scored_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_job_scores_unemailed ON user_job_scores(scored_at) WHERE emailed_at IS NULL;

-- Credentials a self-hosted install sends as x-node-token. token_hash is
-- sha256(hex) of the token; the token itself is shown once and never stored.
CREATE TABLE IF NOT EXISTS node_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_node_tokens_user ON node_tokens(user_id);

-- 0017_storage_caps_push

CREATE TABLE IF NOT EXISTS resumes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INT NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    text TEXT,                                        -- extracted by the client (plain text of a .tex)
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    name TEXT NOT NULL DEFAULT 'Resume',              -- shown and renamed by the user (migration 0034)
    data JSONB,                                       -- structured content tailoring edits (src/saas/resume.ts)
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_resumes_user ON resumes(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resumes_one_primary ON resumes(user_id) WHERE is_primary;

CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind VARCHAR(32) NOT NULL,                        -- 'tailored_resume', 'cover_letter', 'other'
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INT NOT NULL,
    sha256 TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    resume_id UUID REFERENCES resumes(id) ON DELETE SET NULL, -- the base a tailored resume was made from
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_documents_user ON documents(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at);

-- Shared by every user: a normalized form label (plus its sorted options) and
-- the profile key the model named for it. Never a value.
CREATE TABLE IF NOT EXISTS autofill_label_cache (
    cache_key TEXT PRIMARY KEY,                       -- sha256 of the normalized label and options
    label TEXT NOT NULL,                              -- the normalized label, for inspection
    field_key TEXT NOT NULL,
    shape TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_ok_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- 0024: the Telegram chat each linked account gets its match alerts in (src/saas/telegram.ts).
CREATE TABLE IF NOT EXISTS telegram_links (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    chat_id BIGINT NOT NULL UNIQUE,
    username TEXT,
    linked_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Today's estimated spend across every user (src/saas/caps.ts).
CREATE INDEX IF NOT EXISTS idx_ai_requests_created ON ai_requests(created_at);

-- 0018_two_stage_ranking: job and profile embeddings for stage-1 ranking, only where pgvector is available.
CREATE OR REPLACE FUNCTION ensure_vector_schema() RETURNS boolean LANGUAGE plpgsql AS $fn$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
            RETURN false;  -- e.g. postgres:16-alpine
        END IF;
        BEGIN
            CREATE EXTENSION IF NOT EXISTS vector;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'pgvector is installed but CREATE EXTENSION vector failed (%); ranking stays on keywords', SQLERRM;
            RETURN false;
        END;
    END IF;

    -- input_hash: what the embedding was made from (see EMBED_INPUT_HASH in src/saas/embed.ts), so a changed job is
    -- embedded again.
    CREATE TABLE IF NOT EXISTS job_embeddings (
        job_id UUID PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dims INT NOT NULL,
        embedding vector(768) NOT NULL,
        input_hash TEXT NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_job_embeddings_hnsw ON job_embeddings USING hnsw (embedding vector_cosine_ops);
    -- EMBED_DAILY_MAX counts today's rows.
    CREATE INDEX IF NOT EXISTS idx_job_embeddings_created ON job_embeddings(created_at);

    CREATE TABLE IF NOT EXISTS profile_embeddings (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        embedding vector(768) NOT NULL,
        profile_hash TEXT NOT NULL,          -- sha256 of the embedded profile text
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    RETURN true;
END
$fn$;

SELECT ensure_vector_schema();

-- 0019: jobs.updated_at, what GET /v1/feed/jobs (src/saas/feed.ts) pages by.
-- Bumped by a trigger only when something a self-hosted copy stores changes
-- (status, flag, posting fields), never by a re-verification touching
-- last_verified_at: otherwise every seeder pass would resend the whole index.
-- Existing rows get the migration time (no table rewrite).

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_jobs_updated_at_id ON jobs(updated_at, id);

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

-- 0027_account_sync: the full profile, pipeline, drafts and saved answers in the account (src/saas/sync.ts).
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS verdict TEXT CHECK (verdict IN ('PASS', 'MARGINAL', 'FAIL'));
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS matches JSONB;
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS gaps JSONB;
ALTER TABLE user_job_scores ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'match' CHECK (source IN ('match', 'evaluate'));

CREATE TABLE IF NOT EXISTS user_profile_details (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data BYTEA NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS user_pipeline (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED')),
    applied_at TIMESTAMP WITH TIME ZONE,
    follow_up_at TIMESTAMP WITH TIME ZONE,
    followed_up BOOLEAN NOT NULL DEFAULT FALSE,
    data BYTEA NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_user_pipeline_job ON user_pipeline(job_id, status) WHERE job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_drafts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('resume', 'cover_letter', 'cold_email')),
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    data BYTEA NOT NULL,
    saved_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, key_hash)
);

CREATE TABLE IF NOT EXISTS user_answers (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL,
    data BYTEA NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, key_hash)
);

-- 0029_app_feedback: user reports from POST /v1/feedback (src/saas/feedback.ts).
CREATE TABLE IF NOT EXISTS app_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    kind VARCHAR(8) NOT NULL CHECK (kind IN ('bug', 'job', 'idea', 'other')),
    message TEXT NOT NULL,
    page_url TEXT,
    job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
    contact_email VARCHAR(254),
    ip_hash VARCHAR(64) NOT NULL,
    user_agent TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_app_feedback_created ON app_feedback(created_at DESC);

-- 0030_promoted_job_columns: see migrations/0030_promoted_job_columns.sql.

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
    FROM public.jobs_promoted_cols(NEW.structured_metadata) p;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS jobs_promote_cols ON jobs;
CREATE TRIGGER jobs_promote_cols BEFORE INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_promote_cols();

CREATE INDEX IF NOT EXISTS idx_jobs_skills ON jobs USING GIN (skills);
CREATE INDEX IF NOT EXISTS idx_jobs_cities ON jobs USING GIN (cities);
CREATE INDEX IF NOT EXISTS idx_jobs_job_category ON jobs (job_category);
CREATE INDEX IF NOT EXISTS idx_jobs_seniority ON jobs (seniority);
CREATE INDEX IF NOT EXISTS idx_jobs_yoe_min ON jobs (yoe_min);

-- 0031_jobs_title_tsv_index: stage 1's title pool (see migrations/0031_jobs_title_tsv_index.sql).
CREATE INDEX IF NOT EXISTS idx_jobs_title_tsv ON jobs USING GIN (to_tsvector('english', coalesce(title, '')));

-- 0032_job_groups: see migrations/0032_job_groups.sql.

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS group_id text;

-- Member lookups (detail page, locations of a page of results, a user's scores for a group): active members only.
CREATE INDEX IF NOT EXISTS idx_jobs_group_active ON jobs (group_id) WHERE group_id IS NOT NULL AND status = 'active' AND is_flagged = false;

-- 0033_saved_searches: see migrations/0033_saved_searches.sql.
CREATE TABLE IF NOT EXISTS saved_searches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(80),
    params JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_saved_searches_user ON saved_searches(user_id, created_at DESC);

-- 0035_job_source_flags: see migrations/0035_job_source_flags.sql.
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS hidden_reason text GENERATED ALWAYS AS (structured_metadata->>'hidden_reason') STORED,
  ADD COLUMN IF NOT EXISTS apply_process text GENERATED ALWAYS AS (structured_metadata->>'apply_process') STORED,
  ADD COLUMN IF NOT EXISTS source text GENERATED ALWAYS AS (structured_metadata->>'source') STORED,
  ADD COLUMN IF NOT EXISTS source_url text GENERATED ALWAYS AS (structured_metadata->>'source_url') STORED;
CREATE INDEX IF NOT EXISTS idx_jobs_visible_created ON jobs (created_at DESC)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;

-- 0037_stats_snapshot: see migrations/0037_stats_snapshot.sql.
CREATE TABLE IF NOT EXISTS stats_snapshot (
    key text PRIMARY KEY,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- 0036_mcp_tokens: see migrations/0036_mcp_tokens.sql.
ALTER TABLE node_tokens ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'node';

-- 0039: the list routes' narrow indexes; see migrations/0039_list_route_indexes.sql.
CREATE INDEX IF NOT EXISTS idx_jobs_active_company ON jobs (LOWER(TRIM(company)), posted_at DESC NULLS LAST, created_at DESC)
  INCLUDE (company, id, hidden_reason, country_code) WHERE status = 'active' AND is_flagged = false;
CREATE INDEX IF NOT EXISTS idx_jobs_visible_id ON jobs (id)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
ALTER TABLE jobs SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);

-- 0040_admin_audit: see migrations/0040_admin_audit.sql.
CREATE TABLE IF NOT EXISTS admin_audit (
    id BIGSERIAL PRIMARY KEY,
    admin_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at DESC);

-- 0050_status / 0051_pipeline_source: see migrations/.
CREATE TABLE IF NOT EXISTS status_checks (
    id BIGSERIAL PRIMARY KEY,
    component TEXT NOT NULL,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ok BOOLEAN NOT NULL,
    latency_ms INT
);
CREATE INDEX IF NOT EXISTS idx_status_checks_at ON status_checks(at DESC);
CREATE TABLE IF NOT EXISTS incidents (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'minor' CHECK (severity IN ('info', 'minor', 'major')),
    component TEXT,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_incidents_started ON incidents(started_at DESC);
ALTER TABLE user_pipeline ADD COLUMN IF NOT EXISTS source TEXT;

-- 0053_autofill_reports: see migrations/0053_autofill_reports.sql.
CREATE TABLE IF NOT EXISTS autofill_reports (
    id BIGSERIAL PRIMARY KEY,
    ats TEXT NOT NULL,
    host TEXT NOT NULL,
    path TEXT NOT NULL,                  -- query and fragment stripped, id-like segments generalised to :id
    label TEXT NOT NULL,
    canonical TEXT NOT NULL DEFAULT '',  -- the canonical key the field mapped to, '' for none
    reason TEXT NOT NULL,
    field JSONB NOT NULL DEFAULT '{}'::jsonb, -- { type, tag, role, autocomplete, name, id, options, required }
    ext_version TEXT,
    count INT NOT NULL DEFAULT 1,
    first_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (host, label, canonical, reason)
);
CREATE INDEX IF NOT EXISTS idx_autofill_reports_seen ON autofill_reports(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_autofill_reports_ats ON autofill_reports(ats, reason);

-- 0041_referral_links: see migrations/0041_referral_links.sql.
CREATE TABLE IF NOT EXISTS referral_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'pro', -- 0067: was 'basic'
    days INT NOT NULL,
    max_redemptions INT,
    expires_at TIMESTAMP WITH TIME ZONE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS referral_clicks (
    link_id UUID NOT NULL REFERENCES referral_links(id) ON DELETE CASCADE,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ip_hash TEXT NOT NULL,
    ua_class TEXT NOT NULL DEFAULT 'other'
);
CREATE INDEX IF NOT EXISTS idx_referral_clicks_link ON referral_clicks(link_id, at DESC);
CREATE TABLE IF NOT EXISTS referral_redemptions (
    link_id UUID NOT NULL REFERENCES referral_links(id) ON DELETE CASCADE,
    user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    redeemed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
    PRIMARY KEY (link_id, user_id)
);

-- 0042_user_referral_links: see migrations/0042_user_referral_links.sql.
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_links_owner ON referral_links(owner_user_id) WHERE owner_user_id IS NOT NULL;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS reward_status TEXT;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS reward_credits INT NOT NULL DEFAULT 0;

-- 0052_visible_sort_index: see migrations/0052_visible_sort_index.sql.
CREATE INDEX IF NOT EXISTS idx_jobs_visible_sort ON jobs ((COALESCE(posted_at, created_at)) DESC NULLS LAST)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
-- 0060_admin_triage_banner_activity: see migrations/0060_admin_triage_banner_activity.sql.

-- 1. Report triage (src/saas/feedback.ts, GET/PATCH /v1/admin/reports). Both report tables get a status, an internal
-- note and who/when handled it. job_reports had a composite key only, so it gains an id the admin can address.
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'handled', 'dismissed'));
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS handled_by TEXT;
ALTER TABLE app_feedback ADD COLUMN IF NOT EXISTS handled_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'handled', 'dismissed'));
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS admin_note TEXT;
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS handled_by TEXT;
ALTER TABLE job_reports ADD COLUMN IF NOT EXISTS handled_at TIMESTAMP WITH TIME ZONE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_job_reports_id ON job_reports(id);
CREATE INDEX IF NOT EXISTS idx_app_feedback_status ON app_feedback(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_reports_status ON job_reports(status, created_at DESC);
-- Everything the owner had already opened the Reports tab for (the old "reports_seen" marker) starts as seen, not new.
UPDATE app_feedback SET status = 'seen' WHERE status = 'new'
  AND created_at <= COALESCE((SELECT MAX(created_at) FROM admin_audit WHERE action = 'reports_seen'), 'epoch');
UPDATE job_reports SET status = 'seen' WHERE status = 'new'
  AND created_at <= COALESCE((SELECT MAX(created_at) FROM admin_audit WHERE action = 'reports_seen'), 'epoch');

-- 2. Site-wide banner: one row (id = 1). rev comes from a sequence so a re-set banner is never mistaken for a dismissed one.
CREATE SEQUENCE IF NOT EXISTS announcement_rev_seq;
CREATE TABLE IF NOT EXISTS announcements (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    rev BIGINT NOT NULL,
    text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
    link_href TEXT,
    link_label TEXT,
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning')),
    starts_at TIMESTAMP WITH TIME ZONE,
    ends_at TIMESTAMP WITH TIME ZONE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by TEXT,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Activity timeline (GET /v1/admin/users/:id/activity): the two sources with no per-user index.
-- On a logical replica these two must also be created by hand, indexes do not replicate.
CREATE INDEX IF NOT EXISTS idx_app_feedback_user ON app_feedback(user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_audit_target ON admin_audit(target, id DESC);

-- 0061_autofill_rules (see migrations/0061_autofill_rules.sql): AI label mappings keep the platform and field type they were learned for, and one row per
-- (mapping, user hash) counts sightings, so a mapping seen by enough distinct users is served as a rule (src/saas/ai.ts,
-- promotedRules). No user id: the hash is sha256 of a fixed prefix plus the id, cut to 32 hex characters. Idempotent.
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT '';
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS ftype TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS autofill_label_seen (
    cache_key TEXT NOT NULL REFERENCES autofill_label_cache(cache_key) ON DELETE CASCADE,
    user_hash TEXT NOT NULL,
    seen INT NOT NULL DEFAULT 1,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cache_key, user_hash)
);

-- 0062_feed_covering_index: see migrations/0062_feed_covering_index.sql.
CREATE INDEX IF NOT EXISTS idx_jobs_feed_cover ON jobs ((COALESCE(posted_at, created_at)) DESC NULLS LAST)
  INCLUDE (id, country_code, workplace_type, location, group_id, company, posted_at, created_at)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
-- 0063_telegram_instant_alerts (see migrations/0063_telegram_instant_alerts.sql). Idempotent.
ALTER TABLE telegram_links ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMP WITH TIME ZONE;
CREATE TABLE IF NOT EXISTS telegram_alerts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL, -- no FK to jobs: the constraint needs a SHARE ROW EXCLUSIVE lock on jobs, which a long data load holds off at boot
    alerted_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, job_id)
);

-- 0064 feed snapshots
CREATE TABLE IF NOT EXISTS feed_snapshot_meta (
    key TEXT PRIMARY KEY,                 -- "<country>|<workplace>|<days>", e.g. "IN|remote|7", "||0" = no filter
    built_at TIMESTAMP WITH TIME ZONE NOT NULL,
    n INT NOT NULL,                       -- rows stored (< 2001 means the list is complete)
    digest TEXT NOT NULL                  -- md5 of the ordered ids: an unchanged list is not rewritten
);
CREATE TABLE IF NOT EXISTS feed_snapshot_rows (
    key TEXT NOT NULL,
    pos INT NOT NULL,                     -- 0-based rank
    job_id UUID NOT NULL,
    posted_at TIMESTAMP WITH TIME ZONE,   -- COALESCE(posted_at, created_at) of the job when ranked
    PRIMARY KEY (key, pos)
);

-- 0066_ai_request_details (see migrations/0066_ai_request_details.sql). Idempotent.
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS thought_tokens INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS latency_ms INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS attempts SMALLINT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS models_tried TEXT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS error_code TEXT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS credits_q INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS input_chars INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS output_chars INT;

-- 0071_page_scores (see migrations/0071_page_scores.sql).
CREATE TABLE IF NOT EXISTS user_page_scores (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT,
    description TEXT,
    score INT NOT NULL CHECK (score BETWEEN 0 AND 100),
    verdict TEXT,
    reason TEXT,
    matches JSONB NOT NULL DEFAULT '[]',
    gaps JSONB NOT NULL DEFAULT '[]',
    scored_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, fingerprint)
);

-- 0074_follow_alerts: see migrations/0074_follow_alerts.sql.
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

CREATE TABLE IF NOT EXISTS company_logos (
    company_key VARCHAR(120) PRIMARY KEY,
    content_type VARCHAR(64),
    bytes BYTEA,
    fetched_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    not_found BOOLEAN NOT NULL DEFAULT FALSE,
    low_res BOOLEAN NOT NULL DEFAULT FALSE,
    width INTEGER,
    height INTEGER,
    via TEXT
);

CREATE TABLE IF NOT EXISTS company_domains (
    company_key VARCHAR(120) PRIMARY KEY,
    domain TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS company_logo_overrides (
    company_key VARCHAR(120) PRIMARY KEY,
    image_url TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 0077: one company key; see migrations/0077_company_key.sql.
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
  SELECT CASE WHEN right(btrim(c), 1) = ')' THEN public.company_base_tagged(c) ELSE btrim(c) END
$$;

CREATE OR REPLACE FUNCTION company_key(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(public.company_base(c))
$$;

CREATE INDEX IF NOT EXISTS idx_jobs_active_company_key ON jobs (company_key(company), posted_at DESC NULLS LAST, created_at DESC)
  INCLUDE (company, id, hidden_reason, country_code) WHERE status = 'active' AND is_flagged = false;

-- 0078: location trigram index (see migrations/0078_location_trgm_index.sql)
CREATE INDEX IF NOT EXISTS idx_jobs_location_trgm ON jobs USING gin (location gin_trgm_ops);

-- 0079: visible sort index with country_code (see migrations/0080_search_accuracy_indexes.sql)
CREATE INDEX IF NOT EXISTS idx_jobs_visible_country_sort ON jobs (country_code, (COALESCE(posted_at, created_at)) DESC NULLS LAST)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;

-- 0081: stored per-user match scores (see migrations/0081_user_rank_scores.sql)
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
    profile_hash TEXT NOT NULL,
    built_hash TEXT,
    version INT NOT NULL DEFAULT 0,
    build_version INT NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('idle', 'queued', 'building', 'ready', 'failed')),
    scanned INT NOT NULL DEFAULT 0,
    total_estimate INT,
    started_at TIMESTAMP WITH TIME ZONE,
    finished_at TIMESTAMP WITH TIME ZONE,
    scored_through TIMESTAMP WITH TIME ZONE,
    scored_through_id UUID,
    run_after TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    attempts INT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    forced_at TIMESTAMP WITH TIME ZONE,
    error TEXT,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_rank_state_run ON user_rank_state (run_after) WHERE state IN ('queued', 'building', 'failed');

-- 0082: listed jobs without cities (the city filter's "No city listed" arm)
CREATE INDEX IF NOT EXISTS idx_jobs_visible_nocity ON jobs (country_code)
  WHERE cities IS NULL AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL;

-- 0092: jobs that are not active (the admin overview counts these and subtracts them from the total)
CREATE INDEX IF NOT EXISTS idx_jobs_not_active ON jobs (status) WHERE status IS DISTINCT FROM 'active';

-- 0084_product_events: first-party product analytics (src/events.ts).
CREATE TABLE IF NOT EXISTS product_events (
    id BIGSERIAL PRIMARY KEY,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    props JSONB NOT NULL DEFAULT '{}',
    route TEXT,
    status INT,
    -- 0088: anonymous visitor id and approximate location
    visitor_id UUID,
    country TEXT,
    region TEXT,
    city TEXT
);
CREATE INDEX IF NOT EXISTS idx_product_events_at ON product_events (at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_user ON product_events (user_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_name ON product_events (name, at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_visitor ON product_events (visitor_id, at DESC) WHERE visitor_id IS NOT NULL;

-- 0085_error_log: admin observability (src/errorLog.ts, src/cronRuns.ts).
CREATE TABLE IF NOT EXISTS error_log (
    id BIGSERIAL PRIMARY KEY,
    at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    req_id TEXT,
    method TEXT,
    route TEXT,
    status INT,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    source TEXT NOT NULL DEFAULT 'api', -- 'api' | 'cron' | 'client'
    message TEXT,
    body_excerpt TEXT,
    stack TEXT,
    ua TEXT
);
CREATE INDEX IF NOT EXISTS idx_error_log_at ON error_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_error_log_req ON error_log (req_id);
CREATE INDEX IF NOT EXISTS idx_error_log_status ON error_log (status);
CREATE TABLE IF NOT EXISTS cron_runs (
    id BIGSERIAL PRIMARY KEY,
    job TEXT NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    finished_at TIMESTAMP WITH TIME ZONE,
    status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'ok' | 'error' | 'timeout'
    duration_ms INT,
    error TEXT,
    stats JSONB
);
CREATE INDEX IF NOT EXISTS idx_cron_runs_started ON cron_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cron_runs_job ON cron_runs (job, started_at DESC);
-- 0085 cost_settings (src/saas/costSettings.ts)
CREATE TABLE IF NOT EXISTS cost_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_by TEXT
);

-- 0083_user_rank_country: on-demand ranking of one extra country.
CREATE TABLE IF NOT EXISTS user_rank_country (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    country TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'building', 'ready', 'failed')),
    profile_hash TEXT,
    built_hash TEXT,
    scanned INT NOT NULL DEFAULT 0,
    total_estimate INT,
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    started_at TIMESTAMP WITH TIME ZONE,
    finished_at TIMESTAMP WITH TIME ZONE,
    run_after TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    error TEXT,
    UNIQUE (user_id, country)
);
CREATE INDEX IF NOT EXISTS idx_user_rank_country_run ON user_rank_country (run_after) WHERE state IN ('queued', 'building', 'failed');


-- 0087 email_campaigns (src/saas/mail.ts)
CREATE TABLE IF NOT EXISTS email_log (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    campaign TEXT NOT NULL,
    sent_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    provider_id TEXT,
    status TEXT NOT NULL DEFAULT 'sent',
    opened_at TIMESTAMP WITH TIME ZONE,
    clicked_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_email_log_user ON email_log (user_id, campaign);
CREATE INDEX IF NOT EXISTS idx_email_log_sent ON email_log (sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_log_provider ON email_log (provider_id);
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_by TEXT
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_opt_out_at TIMESTAMP WITH TIME ZONE;
CREATE TABLE IF NOT EXISTS company_tier (
    company_key VARCHAR(120) PRIMARY KEY,
    tier TEXT CHECK (tier IN ('product','mnc','service','startup','other')),
    industry TEXT
);
CREATE INDEX IF NOT EXISTS idx_company_tier_industry ON company_tier (industry) WHERE industry IS NOT NULL;

-- 0093_selfhost: self-host mode tables (see migrations/0093_selfhost.sql)
CREATE TABLE IF NOT EXISTS selfhost_catalog (
    id TEXT PRIMARY KEY,
    company TEXT NOT NULL,
    provider TEXT NOT NULL,
    domain TEXT,
    country TEXT,
    url TEXT NOT NULL,
    api TEXT,
    extra JSONB NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'bundled',
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS selfhost_boards (
    catalog_id TEXT PRIMARY KEY,
    selected BOOLEAN NOT NULL DEFAULT TRUE,
    custom BOOLEAN NOT NULL DEFAULT FALSE,
    added_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS selfhost_crawl_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    board_ids TEXT[],
    requested_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    claimed_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_selfhost_crawl_requests_open ON selfhost_crawl_requests (requested_at) WHERE claimed_at IS NULL;
CREATE TABLE IF NOT EXISTS selfhost_crawl_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    finished_at TIMESTAMP WITH TIME ZONE,
    boards INTEGER NOT NULL DEFAULT 0,
    jobs_seen INTEGER NOT NULL DEFAULT 0,
    jobs_new INTEGER NOT NULL DEFAULT 0,
    jobs_expired INTEGER NOT NULL DEFAULT 0,
    errors JSONB NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_selfhost_crawl_runs_started ON selfhost_crawl_runs (started_at DESC);
CREATE TABLE IF NOT EXISTS selfhost_state (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL
);
-- 0096: in-app notifications; each message once (notifications), per-user state in user_notifications.
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('platform', 'suggestion', 'alert')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    link TEXT,
    broadcast BOOLEAN NOT NULL DEFAULT FALSE,
    -- Broadcasts only: who it was sent to, {"active_days": N} (signed in within N days) or null (everyone).
    audience JSONB,
    created_by TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_broadcast ON notifications (created_at DESC) WHERE broadcast;
CREATE TABLE IF NOT EXISTS user_notifications (
    notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    viewed_at TIMESTAMP WITH TIME ZONE,
    clicked_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (notification_id, user_id)
);
-- The bell's list (newest first) and its polled unread count (a partial index holding only unread rows).
CREATE INDEX IF NOT EXISTS idx_user_notifications_feed ON user_notifications (user_id, delivered_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_unread ON user_notifications (user_id) WHERE viewed_at IS NULL;
-- 0098: a broadcast can also go out as email; email_log ties each send to it (one per user per broadcast).
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS email BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE email_log ADD COLUMN IF NOT EXISTS notification_id UUID REFERENCES notifications(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_log_broadcast ON email_log (notification_id, user_id) WHERE notification_id IS NOT NULL;
