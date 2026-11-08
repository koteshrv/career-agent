-- 0072_alerts_last_alert_at: tracks when the cheap instant-alerts pass last alerted each user. Idempotent.
SET LOCAL lock_timeout = '5s';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS last_alert_at TIMESTAMP WITH TIME ZONE;
