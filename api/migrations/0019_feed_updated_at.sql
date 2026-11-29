-- 0019: jobs.updated_at, what GET /v1/feed/jobs (src/saas/feed.ts) pages by.
-- Bumped by a trigger only when something a self-hosted copy stores changes
-- (status, flag, posting fields), never by a re-verification touching
-- last_verified_at: otherwise every seeder pass would resend the whole index.
-- Existing rows get the migration time (no table rewrite).

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_jobs_updated_at_id ON jobs(updated_at, id);

CREATE OR REPLACE FUNCTION jobs_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.status, NEW.is_flagged, NEW.company, NEW.title, NEW.location, NEW.url, NEW.apply_url,
      NEW.workplace_type, NEW.country_code, NEW.raw_description, NEW.cleaned_description,
      NEW.structured_metadata, NEW.posted_at)
     IS DISTINCT FROM
     (OLD.status, OLD.is_flagged, OLD.company, OLD.title, OLD.location, OLD.url, OLD.apply_url,
      OLD.workplace_type, OLD.country_code, OLD.raw_description, OLD.cleaned_description,
      OLD.structured_metadata, OLD.posted_at)
  THEN
    NEW.updated_at := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS jobs_touch_updated_at ON jobs;
CREATE TRIGGER jobs_touch_updated_at BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION jobs_touch_updated_at();
