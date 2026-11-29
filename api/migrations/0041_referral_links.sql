-- 0041: owner-made referral links (src/saas/referralLinks.ts): /r/<code> grants a pass for `days`, with click and
-- redemption counts per link. Not the user-to-user `referrals` table. No raw IPs: ip_hash is the usual salted HMAC.
CREATE TABLE IF NOT EXISTS referral_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'basic',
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
