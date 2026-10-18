-- 0022: one weighted AI credit pool replaces the per-feature allowances (src/saas/credits.ts), and one-time Pro
-- payments (Razorpay Orders, no auto-renew) sit in subscriptions next to the recurring ones.

-- Quarter-credits used per user, per monthly period (an extension answer is 0.25 of a credit). The single
-- conditional upsert in reserve() is what stops overspending.
CREATE TABLE IF NOT EXISTS ai_credits_used (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    quarters INT NOT NULL DEFAULT 0 CHECK (quarters >= 0),
    PRIMARY KEY (user_id, period_start)
);

-- This period's allowance usage carries over at the default weights (evaluate, draft and resume_import 1 credit,
-- answer 0.25; tailored resumes were counted as drafts), so the switch hands nobody a fresh month.
-- ai_allowance_usage (0021), ai_credit_usage and credit_ledger (0014) stay for rollbacks and are no longer read.
INSERT INTO ai_credits_used (user_id, period_start, quarters)
SELECT user_id, period_start, SUM(CASE WHEN feature = 'answer' THEN used ELSE used * 4 END)
FROM ai_allowance_usage GROUP BY user_id, period_start
ON CONFLICT DO NOTHING;

-- A one-time payment: provider_subscription_id is the Razorpay order id, cancel_at_period_end is always TRUE, and
-- there is nothing to cancel or reconcile at the provider.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS once BOOLEAN NOT NULL DEFAULT FALSE;
