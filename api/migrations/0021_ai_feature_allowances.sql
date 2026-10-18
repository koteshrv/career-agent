-- 0021: per-feature monthly AI allowances replace the single credit pool (src/saas/credits.ts).

-- Units used per user, per monthly period, per allowance ('evaluate', 'draft', 'answer', 'resume_import').
-- The single conditional upsert in reserve() is what stops overspending.
CREATE TABLE IF NOT EXISTS ai_allowance_usage (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start TIMESTAMP WITH TIME ZONE NOT NULL,
    feature VARCHAR(32) NOT NULL,
    used INT NOT NULL DEFAULT 0 CHECK (used >= 0),
    PRIMARY KEY (user_id, period_start, feature)
);

-- ai_credit_usage and credit_ledger (0014) are no longer read or written. They stay, so a rollback to the previous
-- image still finds them; drop them in a later migration. Their totals are not carried over: they cannot be split by
-- feature, and the beta has next to no usage, so the current period starts afresh.
