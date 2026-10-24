-- 0032: job groups. An employer posts one job once per location (Accenture: one description 678 times). Each posting
-- stays its own row (own URL, apply link, expiry); the seeder sets group_id = a hash of company + title without city
-- words + description text (docs: career-agent-seeder/docs/ENRICHMENT_V2.md). Search shows one result per group.
--
-- No backfill: ~200k rows on a Pi. ADD COLUMN without a default is catalog-only. A row without group_id is its own
-- group: queries use COALESCE(group_id, id::text) as the group key.

SET LOCAL lock_timeout = '10s';

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS group_id text;

-- Member lookups (detail page, locations of a page of results, a user's scores for a group): active members only.
CREATE INDEX IF NOT EXISTS idx_jobs_group_active ON jobs (group_id) WHERE group_id IS NOT NULL AND status = 'active' AND is_flagged = false;
