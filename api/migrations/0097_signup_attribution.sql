-- 0097: where a new account came from (first touch: utm_source, else referring site name, else 'direct'), taken from the
-- visitor's first visit and sent when the account is created. NULL = created before this, or the visitor had Do Not Track on.
-- Additive and nullable: no table rewrite. signup_landing is a path only (no query, no host).
SET LOCAL lock_timeout = '5s';
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS signup_source TEXT,
  ADD COLUMN IF NOT EXISTS signup_medium TEXT,
  ADD COLUMN IF NOT EXISTS signup_campaign TEXT,
  ADD COLUMN IF NOT EXISTS signup_landing TEXT;
