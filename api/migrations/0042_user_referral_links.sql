-- 0042: every user's own invite link (src/saas/referralLinks.ts, GET /v1/referrals/mine): a referral_links row of kind 'user'
-- owned by the user. The invitee gets REFERRAL_INVITEE_CREDITS AI credits on redeeming, the owner REFERRAL_INVITER_CREDITS
-- (up to REFERRAL_INVITER_CAP_CREDITS in all), as ai_bonus_credits. reward_status records what happened to the owner's reward
-- ('granted', or why not); reward_credits what they got. Replaces the old users.referral_code / referrals system, whose tables stay.
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_links_owner ON referral_links(owner_user_id) WHERE owner_user_id IS NOT NULL;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS reward_status TEXT;
ALTER TABLE referral_redemptions ADD COLUMN IF NOT EXISTS reward_credits INT NOT NULL DEFAULT 0;
