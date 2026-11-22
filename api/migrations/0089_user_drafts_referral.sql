-- Referral drafts sync to the account (sync.ts draftSchema allows kind 'referral'), but the 0027 check only allowed the first three kinds, so every referral save failed.
SET LOCAL lock_timeout = '10s';
ALTER TABLE user_drafts DROP CONSTRAINT IF EXISTS user_drafts_kind_check;
ALTER TABLE user_drafts ADD CONSTRAINT user_drafts_kind_check CHECK (kind IN ('resume', 'cover_letter', 'cold_email', 'referral'));
