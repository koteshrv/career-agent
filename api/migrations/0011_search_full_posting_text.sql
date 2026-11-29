-- Migration: search the full posting text, not only the AI summary
--
-- Problem: search_tsv indexed coalesce(cleaned_description, raw_description),
-- so for a job that has an AI summary only the summary was searchable. The
-- summary keeps about a fifth of the posting. Measured on 37,115 enriched
-- jobs, a posting that mentions a skill only outside its summary could not be
-- found by it: 5% of "python" postings, 26% of "aws", 36% of "salesforce".
--
-- Fix: index the summary and the raw posting together. Each is cut at
-- 100,000 characters (a tsvector cannot exceed 1 MB).
--
-- The expression of a stored generated column cannot be changed in place on
-- Postgres 16, so the column is dropped and added again. That rewrites the
-- table under an exclusive lock and rebuilds the index, once, at boot.

ALTER TABLE jobs DROP COLUMN IF EXISTS search_tsv;

ALTER TABLE jobs ADD COLUMN search_tsv tsvector
    GENERATED ALWAYS AS (
        to_tsvector('english',
            coalesce(title, '') || ' ' || coalesce(company, '') || ' ' ||
            left(coalesce(cleaned_description, ''), 100000) || ' ' ||
            left(coalesce(raw_description, ''), 100000))
        || jsonb_to_tsvector('english', coalesce(structured_metadata, '{}'::jsonb), '["string"]')
    ) STORED;

CREATE INDEX IF NOT EXISTS idx_jobs_search_tsv ON jobs USING GIN (search_tsv);
