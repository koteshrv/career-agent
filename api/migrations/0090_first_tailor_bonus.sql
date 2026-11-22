-- 0090: one first-tailor bonus per account (src/saas/features.ts grantFirstTailorBonus). The owner's feature switches live in
-- app_settings key 'features' (no new table). A unique partial index on an existing small table; no rewrite.
SET LOCAL lock_timeout = '10s';
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_bonus_first_tailor ON ai_bonus_credits (user_id) WHERE reason = 'first_tailor_bonus';
