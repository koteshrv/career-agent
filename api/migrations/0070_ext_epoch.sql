-- Signing out bumps this, which invalidates the extension tokens signed with the old value.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ext_epoch integer NOT NULL DEFAULT 0;
