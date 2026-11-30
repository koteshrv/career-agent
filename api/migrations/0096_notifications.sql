-- 0096: in-app notifications. `notifications` holds each message once (an admin broadcast, or a per-user note such as a
-- new-match alert); `user_notifications` is the per-user state of it (delivered, viewed, clicked), one row per user, so a
-- broadcast body is never copied per user. New tables only: no rewrite of an existing one.
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('platform', 'suggestion', 'alert')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    link TEXT,
    broadcast BOOLEAN NOT NULL DEFAULT FALSE,
    -- Broadcasts only: who it was sent to, {"active_days": N} (signed in within N days) or null (everyone).
    audience JSONB,
    created_by TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_broadcast ON notifications (created_at DESC) WHERE broadcast;
CREATE TABLE IF NOT EXISTS user_notifications (
    notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    viewed_at TIMESTAMP WITH TIME ZONE,
    clicked_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (notification_id, user_id)
);
-- The bell's list (newest first) and its polled unread count (a partial index holding only unread rows).
CREATE INDEX IF NOT EXISTS idx_user_notifications_feed ON user_notifications (user_id, delivered_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_unread ON user_notifications (user_id) WHERE viewed_at IS NULL;
