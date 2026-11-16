-- 0087: welcome / win-back email via Brevo (src/saas/mail.ts). email_log: one row per email sent, updated by Brevo's webhook
-- (opened_at, clicked_at, status). app_settings: owner-editable key/value (key 'email': the win-back schedule). users.email_opt_out_at:
-- set by the unsubscribe link and by hard bounces / spam complaints; such users get no welcome or win-back mail.
-- New tables and a nullable column without default: no rewrite.
SET LOCAL lock_timeout = '10s';
CREATE TABLE IF NOT EXISTS email_log (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    campaign TEXT NOT NULL,
    sent_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    provider_id TEXT,
    status TEXT NOT NULL DEFAULT 'sent',
    opened_at TIMESTAMP WITH TIME ZONE,
    clicked_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_email_log_user ON email_log (user_id, campaign);
CREATE INDEX IF NOT EXISTS idx_email_log_sent ON email_log (sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_log_provider ON email_log (provider_id);
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    updated_by TEXT
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_opt_out_at TIMESTAMP WITH TIME ZONE;
