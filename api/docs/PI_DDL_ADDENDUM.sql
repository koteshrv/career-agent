-- Pi (logical replica): DDL does not replicate, so run this by hand on the Pi BEFORE the primary gets migration 0061,
-- then add the new table to the publication on the primary (the replica needs the table to exist first).
-- Same statements as migrations/0061_autofill_rules.sql. Idempotent.
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT '';
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS ftype TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS autofill_label_seen (
    cache_key TEXT NOT NULL REFERENCES autofill_label_cache(cache_key) ON DELETE CASCADE,
    user_hash TEXT NOT NULL,
    seen INT NOT NULL DEFAULT 1,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cache_key, user_hash)
);
-- On the primary, only if the publication is not FOR ALL TABLES:
--   ALTER PUBLICATION <name> ADD TABLE autofill_label_seen;
--   ALTER SUBSCRIPTION <name> REFRESH PUBLICATION;   -- on the Pi
-- autofill_label_cache and autofill_reports already replicate; new columns on the cache need the Pi columns first (above).

-- 0072_alerts_last_alert_at:
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS last_alert_at TIMESTAMP WITH TIME ZONE;

