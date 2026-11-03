-- 0042: every user's own invite link (src/saas/referralLinks.ts, GET /v1/referrals/mine): a referral_links row of kind 'user'
-- owned by the user. The invitee gets REFERRAL_INVITEE_DAYS of Pro on redeeming, the owner REFERRAL_INVITER_DAYS (capped);
-- reward_status records what happened to the owner's reward ('granted', or why not).
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_links_owner ON referral_links(owner_user_id) WHERE owner_user_id IS NOT NULL;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS reward_status TEXT;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS reward_subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL;
