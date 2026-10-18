-- 0026: referrals ("give 20, get 20", src/saas/referrals.ts) and bonus AI credits that do not reset monthly.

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
