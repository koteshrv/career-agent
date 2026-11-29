-- 0067_single_pro_plan: one paid plan, 'pro'. The pass sold as "Pro" was stored as 'basic'; the old 1,000-credit 'pro'
-- tier is retired (its rows keep working, at Pro's 400 credits). Every stored 'basic' becomes 'pro'. Data only, plus a
-- column default (catalogue-only change): no table rewrite, no indexes, no FKs. plan / next_plan are plain TEXT with
-- no CHECK constraint or enum. updated_at is left alone: it orders a user's rows (billing.ts currentRow). Idempotent.
SET LOCAL lock_timeout = '15s'; -- fail fast instead of queueing behind a long writer and stalling every other write
UPDATE subscriptions SET plan = 'pro' WHERE plan = 'basic';
UPDATE subscriptions SET next_plan = 'pro' WHERE next_plan = 'basic';
UPDATE referral_links SET plan = 'pro' WHERE plan = 'basic';
ALTER TABLE referral_links ALTER COLUMN plan SET DEFAULT 'pro';
