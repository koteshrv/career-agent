-- 0095: the AI credits a pass was sold with (credits.ts CREDITS_PRO, 200 since the single plan). A pass bought before has NULL and
-- keeps its plan's old value (Pro 400, Plus 200) until it ends. Additive and nullable: no table rewrite.
SET LOCAL lock_timeout = '5s';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS credits INT;
