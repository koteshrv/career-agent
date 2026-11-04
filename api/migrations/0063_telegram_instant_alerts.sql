-- 0063_telegram_instant_alerts: instant Telegram alerts for new matches (src/saas/telegram.ts). telegram_alerts records
-- which jobs a user was already alerted about (so a job is never sent twice and the per-hour/day limits can be counted);
-- telegram_links.blocked_at is set when Telegram answers 403 (the user blocked the bot): alerts stop and Settings shows
-- "reconnect". Linking again clears it. Idempotent.
ALTER TABLE telegram_links ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMP WITH TIME ZONE;
CREATE TABLE IF NOT EXISTS telegram_alerts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    alerted_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, job_id)
);
