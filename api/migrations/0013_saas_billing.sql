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
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id, updated_at DESC);

-- Kept after account deletion (GST records), detached from the user.
CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,                      -- provider invoice id, else payment id
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
    provider TEXT NOT NULL,
    amount NUMERIC(12, 2) NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL,
    url TEXT,
    issued_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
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
