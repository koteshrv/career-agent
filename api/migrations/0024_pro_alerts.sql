-- 0024: Pro-only match alerts by email and Telegram.

-- The digest is now opt-in (src/saas/profile.ts defaults digest_enabled to false). Profiles saved under the old
-- default of true never chose it, and the web app has had no switch for it, so every one starts off.
UPDATE user_profiles SET profile = profile || '{"digest_enabled": false}'::jsonb
WHERE COALESCE((profile->>'digest_enabled')::boolean, true);

-- The Telegram chat each linked account gets its alerts in (src/saas/telegram.ts). One chat, one account.
CREATE TABLE IF NOT EXISTS telegram_links (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    chat_id BIGINT NOT NULL UNIQUE,
    username TEXT,
    linked_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
