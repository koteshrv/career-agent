-- Backfill the promoted jobs columns (migration 0030) from structured_metadata, one id range per run.
-- Only these columns are SET, so jobs_before_write (search_tsv, updated_at) skips its work, and
-- jobs_promote_cols sees structured_metadata unchanged. Uses the same jobs_promoted_cols() as the trigger.
-- jobs.id is a UUID: slice by hex prefix, lo <= id < hi; hi=NULL means no upper bound. Idempotent
-- (only rows whose columns differ are written), so a re-run or an interrupted run is safe.
--
--   P=(0 1 2 3 4 5 6 7 8 9 a b c d e f)
--   for i in {0..15}; do
--     lo="'${P[i]}0000000-0000-0000-0000-000000000000'"
--     if [ $i -lt 15 ]; then hi="'${P[i+1]}0000000-0000-0000-0000-000000000000'"; else hi=NULL; fi
--     psql "$DATABASE_URL" -v lo="$lo" -v hi="$hi" -f scripts/backfill_promoted_cols.sql
--   done
--
-- Each run prints the verify counts at the end (non-null per column over the whole table).

\set ON_ERROR_STOP on
SET statement_timeout = 0;

UPDATE jobs j
   SET core_title = p.core_title, job_category = p.job_category, seniority = p.seniority,
       yoe_min = p.yoe_min, yoe_max = p.yoe_max, skills = p.skills, cities = p.cities
  FROM jobs s, LATERAL jobs_promoted_cols(s.structured_metadata) p
 WHERE s.id = j.id AND j.id >= :lo::uuid AND (:hi::uuid IS NULL OR j.id < :hi::uuid)
   AND (j.core_title, j.job_category, j.seniority, j.yoe_min, j.yoe_max, j.skills, j.cities)
       IS DISTINCT FROM (p.core_title, p.job_category, p.seniority, p.yoe_min, p.yoe_max, p.skills, p.cities);

-- Verify: non-null counts per column.
SELECT count(*) AS total, count(core_title) AS core_title, count(job_category) AS job_category,
       count(seniority) AS seniority, count(yoe_min) AS yoe_min, count(yoe_max) AS yoe_max,
       count(skills) AS skills, count(cities) AS cities
  FROM jobs;
