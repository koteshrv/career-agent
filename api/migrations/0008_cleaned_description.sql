-- Migration: 0008_cleaned_description.sql
-- Adds cleaned_description (AI-processed clean markdown summary) to jobs and job_submissions tables.

BEGIN;

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS cleaned_description TEXT;
ALTER TABLE job_submissions ADD COLUMN IF NOT EXISTS cleaned_description TEXT;

COMMIT;
