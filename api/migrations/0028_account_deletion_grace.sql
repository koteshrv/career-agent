-- 0028: deleting an account keeps its rows for 90 days (DELETE /v1/account sets users.deleted_at, which every
-- sign-in and cron path already filters on), then POST /v1/cron/purge-deleted hard-deletes them. The email column
-- is renamed to deleted+<id>@invalid at deletion so the address can open a brand-new account; the original is
-- kept here, AES-256-GCM encrypted with FILE_ENC_KEY (src/saas/storage.ts encrypt), for fraud and billing checks.
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_email BYTEA;
