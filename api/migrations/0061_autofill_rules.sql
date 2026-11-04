-- 0061_autofill_rules: AI label mappings keep the platform and field type they were learned for, and one row per
-- (mapping, user hash) counts sightings, so a mapping seen by enough distinct users is served as a rule (src/saas/ai.ts,
-- promotedRules). No user id: the hash is sha256 of a fixed prefix plus the id, cut to 32 hex characters. Idempotent.
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT '';
ALTER TABLE autofill_label_cache ADD COLUMN IF NOT EXISTS ftype TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS autofill_label_seen (
    cache_key TEXT NOT NULL REFERENCES autofill_label_cache(cache_key) ON DELETE CASCADE,
    user_hash TEXT NOT NULL,
    seen INT NOT NULL DEFAULT 1,
    last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cache_key, user_hash)
);
