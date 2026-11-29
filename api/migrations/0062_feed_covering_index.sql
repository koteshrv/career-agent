-- 0062: one covering index for the filtered feed (GET /v1/jobs without q: country, workplace_type, location city,
-- posted_within_days, and the paged "diverse" order). searchJobRowsUncached ranks the WHOLE matching set (employer
-- interleaving needs every match) and only then takes the page, so what it must read is the ranking columns of every
-- match. Without this index that was a heap scan: the whole 1.2 GB table for a city (the regex cannot use an index),
-- thousands of scattered heap pages for country+workplace, 98k pages for country+posted_within_days. Here every column
-- the matching and ranking need (the filter columns, the sort key, group_id, company) is in the index, so the same
-- queries become index-only scans over a ~100 MB index (visibility map permitting: autovacuum keeps it set).
-- The key is the sort expression of idx_jobs_visible_sort, so the posted_within_days range still bounds the scan.
--
-- The migration runner wraps each file in a transaction, so this cannot be CONCURRENTLY: the build holds a SHARE lock
-- (reads go on, writes to jobs wait) for the build, tens of seconds at 900k rows. On a large deployment build it by hand first with
-- the same statement plus CONCURRENTLY (FEED_IO_INDEXES.sql); IF NOT EXISTS then makes this a no-op.
-- A logical replica needs the same index by hand: logical replication does not copy DDL.

SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS idx_jobs_feed_cover ON jobs ((COALESCE(posted_at, created_at)) DESC NULLS LAST)
  INCLUDE (id, country_code, workplace_type, location, group_id, company, posted_at, created_at)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
