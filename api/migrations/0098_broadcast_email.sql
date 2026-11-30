-- 0098: "also send as email" for an admin broadcast (src/saas/mail.ts, adminNotifications.ts). notifications.email marks a
-- broadcast whose message also goes out by mail; email_log.notification_id ties each send to its broadcast, and the partial
-- unique index makes one mail per user per broadcast a database fact (the claim INSERT in mail.ts), so a retry never double-sends.
-- A nullable column and a default-false column on small tables: no rewrite.
SET LOCAL lock_timeout = '10s';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS email BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE email_log ADD COLUMN IF NOT EXISTS notification_id UUID REFERENCES notifications(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_log_broadcast ON email_log (notification_id, user_id) WHERE notification_id IS NOT NULL;
