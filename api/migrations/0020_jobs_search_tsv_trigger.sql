-- 0020: jobs.search_tsv is kept by a trigger instead of being a generated column.
--
-- Problem: 0019 added a BEFORE UPDATE row trigger on jobs. On Postgres 16 any
-- BEFORE UPDATE row trigger makes every UPDATE recompute every STORED
-- generated column (the trigger may change any column, so Postgres cannot
-- skip it), even one that only sets last_verified_at. Measured on 2,000 rows:
-- 6.25 s and 68.6 MB of WAL with the trigger, 0.11 s and 0.42 MB without. A
-- seeder verify pass over the whole index re-ran to_tsvector over ~200 KB of
-- text per row.
--
-- Fix: DROP EXPRESSION turns search_tsv into a plain column. It only changes
-- the catalog (no rewrite, existing values kept). One BEFORE INSERT OR UPDATE
-- trigger, jobs_before_write(), then recomputes it on INSERT or when a column
-- it is built from changes, with the exact expression of 0011, and also does
-- 0019's updated_at bump (same rule), replacing jobs_touch_updated_at.
--
-- DROP EXPRESSION takes an ACCESS EXCLUSIVE lock on jobs; lock_timeout makes
-- the boot fail fast rather than queue every query behind a long reader.

SET LOCAL lock_timeout = '10s';

ALTER TABLE jobs ALTER COLUMN search_tsv DROP EXPRESSION IF EXISTS;

CREATE OR REPLACE FUNCTION jobs_before_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- 0019's rule: only what a self-hosted copy stores bumps updated_at. A re-verification
    -- (last_verified_at, verification_count) stops here, without touching search_tsv.
    IF (NEW.status, NEW.is_flagged, NEW.company, NEW.title, NEW.location, NEW.url, NEW.apply_url,
        NEW.workplace_type, NEW.country_code, NEW.raw_description, NEW.cleaned_description,
        NEW.structured_metadata, NEW.posted_at)
       IS NOT DISTINCT FROM
       (OLD.status, OLD.is_flagged, OLD.company, OLD.title, OLD.location, OLD.url, OLD.apply_url,
        OLD.workplace_type, OLD.country_code, OLD.raw_description, OLD.cleaned_description,
        OLD.structured_metadata, OLD.posted_at)
    THEN
      RETURN NEW;
    END IF;
    NEW.updated_at := CURRENT_TIMESTAMP;
    -- search_tsv is built from these alone (all of them are in the list above).
    IF (NEW.title, NEW.company, NEW.cleaned_description, NEW.raw_description, NEW.structured_metadata)
       IS NOT DISTINCT FROM
       (OLD.title, OLD.company, OLD.cleaned_description, OLD.raw_description, OLD.structured_metadata)
    THEN
      RETURN NEW;
    END IF;
  END IF;
  -- Must stay identical to 0011's generated expression: rows written before 0020 hold its output.
  NEW.search_tsv :=
      to_tsvector('english',
          coalesce(NEW.title, '') || ' ' || coalesce(NEW.company, '') || ' ' ||
          left(coalesce(NEW.cleaned_description, ''), 100000) || ' ' ||
          left(coalesce(NEW.raw_description, ''), 100000))
      || jsonb_to_tsvector('english', coalesce(NEW.structured_metadata, '{}'::jsonb), '["string"]');
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS jobs_touch_updated_at ON jobs;
DROP FUNCTION IF EXISTS jobs_touch_updated_at();
DROP TRIGGER IF EXISTS jobs_before_write ON jobs;
CREATE TRIGGER jobs_before_write BEFORE INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_before_write();
