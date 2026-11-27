-- 0093_selfhost: tables of self-host mode (SELFHOST=1, docs/SELFHOST.md, contract section 5). Empty on the hosted API.
-- The api writes selfhost_boards, selfhost_crawl_requests and selfhost_state; the crawler (seeder, CRAWLER_MODE=selfhost)
-- writes selfhost_catalog and selfhost_crawl_runs. New tables only: idempotent, no rewrite.
-- (0092 is left free: the owner has an unmerged 0092 in another checkout.)
SET LOCAL lock_timeout = '5s';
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
