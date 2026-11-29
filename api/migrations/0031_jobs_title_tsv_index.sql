-- 0031: a GIN index on the title's tsvector, for stage 1's title pool (src/saas/matching.ts keyword()): the profile's
-- roles OR skills against the title alone, so a job whose jobs.skills is NULL is still retrieved. search_tsv is no
-- substitute: it holds the whole description, and checking it row by row is what made stage 1 take 6.7 s on prod.
--
-- An expression index, not a column: no table rewrite and no trigger change; the query repeats the expression exactly.
-- The migration runner wraps each file in a transaction, so this cannot be CONCURRENTLY: the build holds a SHARE lock
-- (reads go on, writes to jobs wait) for as long as it takes to tokenise ~200k short titles. To skip that wait on a large deployment,
-- build it by hand first with the same statement plus CONCURRENTLY; IF NOT EXISTS then makes this a no-op.

SET LOCAL lock_timeout = '10s';

CREATE INDEX IF NOT EXISTS idx_jobs_title_tsv ON jobs USING GIN (to_tsvector('english', coalesce(title, '')));
