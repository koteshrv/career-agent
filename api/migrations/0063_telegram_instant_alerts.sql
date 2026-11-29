-- 0063_telegram_instant_alerts: instant Telegram alerts for new matches (src/saas/telegram.ts). telegram_alerts records
-- which jobs a user was already alerted about (so a job is never sent twice and the per-hour/day limits can be counted);
-- telegram_links.blocked_at is set when Telegram answers 403 (the user blocked the bot): alerts stop and Settings shows
-- "reconnect". Linking again clears it. Idempotent.
SET LOCAL lock_timeout = '15s'; -- fail fast instead of queueing behind a long writer and stalling every other write
ALTER TABLE telegram_links ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMP WITH TIME ZONE;
CREATE TABLE IF NOT EXISTS telegram_alerts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id UUID NOT NULL, -- no FK to jobs: the constraint needs a SHARE ROW EXCLUSIVE lock on jobs, which a long data load holds off at boot
    alerted_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, job_id)
);
