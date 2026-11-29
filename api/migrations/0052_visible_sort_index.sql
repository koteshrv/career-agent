-- 0052: an index on the sort key every search orders by, COALESCE(posted_at, created_at), newest first, over the jobs a
-- search can show. Two things use it:
--  - posted_within_days: the date test (COALESCE(posted_at, created_at) >= now() - N days) becomes an index range, so
--    "sales, last 7 days" reads the jobs of those days instead of every "sale" title on the index and then filtering
--    them (measured on a large deployment: 2.5 s, over the 10 s statement timeout under load; throwaway copy of 80k jobs: 313 ms -> 23 ms).
--  - the newest-first candidate pools of a keyword search (t1, t2 in searchJobRowsUncached).
-- A partial index with the same predicate as idx_jobs_visible_created, so it stays small (~12 MB at 900k jobs) and only
-- visible, active jobs pay for it on write. Searches with include_hidden=1 simply do not use it.
--
-- The migration runner wraps each file in a transaction, so this cannot be CONCURRENTLY: the build holds a SHARE lock
-- (reads go on, writes to jobs wait) for the build, which for a ~900k-row expression index is some seconds. To avoid that
-- wait on a large deployment, build it by hand first with the same statement plus CONCURRENTLY; IF NOT EXISTS then makes this a no-op.
-- A logical replica needs the same index created by hand: logical replication does not copy DDL.

SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS idx_jobs_visible_sort ON jobs ((COALESCE(posted_at, created_at)) DESC NULLS LAST)
  WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL;
