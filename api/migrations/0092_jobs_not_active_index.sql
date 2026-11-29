-- 0092: a small partial index on the jobs that are not active (about 13% of the table). The admin overview's "active" count was
-- `status = 'active'` with no usable index (0073 dropped idx_jobs_status_active): a whole-heap seq scan that outlasted the 10 s
-- statement timeout on a big table, so the card showed 0 and the scan ran again on every auto-refresh. The overview now counts
-- `status IS DISTINCT FROM 'active'` (an index-only scan on this) and subtracts it from the total. Active rows never enter it, so
-- inserts and updates of active jobs pay nothing.
-- On a big live database build it by hand first with CREATE INDEX CONCURRENTLY, then IF NOT EXISTS makes this a no-op.
SET LOCAL lock_timeout = '10s';
CREATE INDEX IF NOT EXISTS idx_jobs_not_active ON jobs (status) WHERE status IS DISTINCT FROM 'active';
