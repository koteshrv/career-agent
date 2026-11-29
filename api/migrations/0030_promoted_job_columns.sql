-- 0030: promote hot structured_metadata keys (docs: career-agent-seeder/docs/ENRICHMENT_V2.md) to indexed
-- jobs columns, derived by a trigger so the seeder's INSERT SQL does not change.
--
-- No backfill here: a large deployment may have ~200k rows. ADD COLUMN without a default is catalog-only; the
-- indexes build over all-NULL columns (cheap). Existing rows are filled by scripts/backfill_promoted_cols.sql.
--
-- Trigger order: Postgres fires same-timing row triggers alphabetically. jobs_before_write (0020, owns
-- search_tsv and updated_at) sorts before jobs_promote_cols, so it runs first. Its change detection compares
-- named columns only, none of them promoted, and this trigger writes promoted columns only, so neither
-- can disturb the other; a promoted-column-only UPDATE leaves search_tsv alone.

SET LOCAL lock_timeout = '10s';

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS core_title text,
  ADD COLUMN IF NOT EXISTS job_category text,
  ADD COLUMN IF NOT EXISTS seniority text,
  ADD COLUMN IF NOT EXISTS yoe_min int,
  ADD COLUMN IF NOT EXISTS yoe_max int,
  ADD COLUMN IF NOT EXISTS skills text[],
  ADD COLUMN IF NOT EXISTS cities text[];

-- One definition, used by the trigger and the backfill so they cannot disagree.
-- Text only when the JSON value is a string; ints only when it is a number in 0..100 (a wild value
-- must not make an INSERT fail); lists keep string elements only; empty lists become NULL.
CREATE OR REPLACE FUNCTION jobs_promoted_cols(m jsonb)
RETURNS TABLE (core_title text, job_category text, seniority text, yoe_min int, yoe_max int, skills text[], cities text[])
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT
    CASE WHEN jsonb_typeof(m->'core_title') = 'string' THEN m->>'core_title' END,
    CASE WHEN jsonb_typeof(m->'job_category') = 'string' THEN m->>'job_category' END,
    CASE WHEN jsonb_typeof(m->'seniority') = 'string' THEN m->>'seniority' END,
    CASE WHEN jsonb_typeof(m->'yoe_min') = 'number' AND (m->>'yoe_min')::numeric BETWEEN 0 AND 100
         THEN round((m->>'yoe_min')::numeric)::int END,
    CASE WHEN jsonb_typeof(m->'yoe_max') = 'number' AND (m->>'yoe_max')::numeric BETWEEN 0 AND 100
         THEN round((m->>'yoe_max')::numeric)::int END,
    (SELECT array_agg(DISTINCT s ORDER BY s) FROM (
       SELECT lower(btrim(e.v #>> '{}')) AS s
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m->'tech_stack') = 'array' THEN m->'tech_stack' ELSE '[]' END) e(v)
        WHERE jsonb_typeof(e.v) = 'string'
       UNION ALL
       SELECT lower(btrim(e.v #>> '{}'))
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m->'required_skills') = 'array' THEN m->'required_skills' ELSE '[]' END) e(v)
        WHERE jsonb_typeof(e.v) = 'string') x WHERE s <> ''),
    (SELECT array_agg(c.v #>> '{}' ORDER BY c.n)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m->'cities') = 'array' THEN m->'cities' ELSE '[]' END)
            WITH ORDINALITY c(v, n)
      WHERE jsonb_typeof(c.v) = 'string' AND btrim(c.v #>> '{}') <> '')
$$;

CREATE OR REPLACE FUNCTION jobs_promote_cols() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.structured_metadata IS NOT DISTINCT FROM OLD.structured_metadata THEN
    RETURN NEW;
  END IF;
  SELECT p.core_title, p.job_category, p.seniority, p.yoe_min, p.yoe_max, p.skills, p.cities
    INTO NEW.core_title, NEW.job_category, NEW.seniority, NEW.yoe_min, NEW.yoe_max, NEW.skills, NEW.cities
    FROM jobs_promoted_cols(NEW.structured_metadata) p;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS jobs_promote_cols ON jobs;
CREATE TRIGGER jobs_promote_cols BEFORE INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_promote_cols();

CREATE INDEX IF NOT EXISTS idx_jobs_skills ON jobs USING GIN (skills);
CREATE INDEX IF NOT EXISTS idx_jobs_cities ON jobs USING GIN (cities);
CREATE INDEX IF NOT EXISTS idx_jobs_job_category ON jobs (job_category);
CREATE INDEX IF NOT EXISTS idx_jobs_seniority ON jobs (seniority);
CREATE INDEX IF NOT EXISTS idx_jobs_yoe_min ON jobs (yoe_min);
