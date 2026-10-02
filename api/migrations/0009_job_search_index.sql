-- Migration: full-text search index for GET /v1/jobs
--
-- Problem: `q` was matched with leading-wildcard ILIKE against title, company,
-- the full description and structured_metadata::text. No index can serve
-- that, so every search read and decompressed every active job (1.5-3 s per
-- search in production with no other load).
--
-- Fix: a stored tsvector over the same fields, with a GIN index. Search
-- becomes whole-word matching with English stemming ("engineers" matches
-- "engineer"; "java" no longer matches "javascript").
--
-- The description is cut at 100,000 characters: a tsvector cannot exceed
-- 1 MB, and one oversized row would otherwise fail the whole statement.
--
-- Adding a stored generated column rewrites the table under an exclusive
-- lock, so this runs once at boot and takes time proportional to the size of
-- `jobs`. From here on, migration files have no BEGIN/COMMIT of their own:
-- src/migrate.ts wraps each file in a transaction.

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS search_tsv tsvector
    GENERATED ALWAYS AS (
        to_tsvector('english',
            coalesce(title, '') || ' ' || coalesce(company, '') || ' ' ||
            left(coalesce(cleaned_description, raw_description, ''), 100000))
        || jsonb_to_tsvector('english', coalesce(structured_metadata, '{}'::jsonb), '["string"]')
    ) STORED;

CREATE INDEX IF NOT EXISTS idx_jobs_search_tsv ON jobs USING GIN (search_tsv);
