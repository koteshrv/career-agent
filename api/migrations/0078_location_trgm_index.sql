-- 0078: a trigram index on jobs.location. The city filter is `location ~* '(^|\W)City(\W|$)'` (jobs whose `cities` the enrichment has
-- not filled, 40% of the table, fall back to it): without an index that regex read every row, 4 s for "Hyderabad" on a small server, and a
-- handful of those at once saturated its CPU. pg_trgm turns the regex into an index lookup.
-- On a large deployment build it by hand first (same statement), then IF NOT EXISTS makes this a no-op. The runner's transaction rules out CONCURRENTLY.
SET LOCAL lock_timeout = '10s';
CREATE INDEX IF NOT EXISTS idx_jobs_location_trgm ON jobs USING gin (location gin_trgm_ops);
