-- 0084: first-party product analytics (POST /v1/events, /v1/client-errors, server-side emits; src/events.ts).
-- No IP, no email, no free text: name is an allowlist, props are short scalars (<= 1 KB). New table, so no rewrite.
SET LOCAL lock_timeout = '10s';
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
