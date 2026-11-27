-- ONE-OFF, NOT RUN. Merges company_logos (and company_domains) rows that the shared company key now treats as one
-- employer: 'cisco (cisco)' -> 'cisco', 'pwc (nonpublic postings)' -> 'pwc'. Needs migration 0077 (company_key()).
-- The logo kept for each merged key is the largest real image among the rows that fold into it, including the row
-- already at the normalised key; with no image anywhere, the freshest not_found marker is kept.
--
-- Run after deploying the code that uses companyKey() for lookups (otherwise nothing reads the merged keys), outside
-- peak hours, as:  psql -v ON_ERROR_STOP=1 -f scripts/merge-logo-keys.sql
-- It is one transaction: inspect the two SELECTs below, then COMMIT (the script ends in ROLLBACK so a first run is a
-- dry run; change the last line to COMMIT to apply).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Every logo row with the normalised key it folds to; only keys that change or collide are touched.
CREATE TEMP TABLE logo_fold ON COMMIT DROP AS
SELECT company_key AS old_key, company_key(company_key) AS new_key, content_type, bytes, fetched_at, not_found
FROM company_logos;

CREATE TEMP TABLE logo_touched ON COMMIT DROP AS
SELECT DISTINCT new_key FROM logo_fold WHERE new_key <> old_key;

-- The winner per normalised key: a real image first, the biggest image, then the newest fetch.
CREATE TEMP TABLE logo_winner ON COMMIT DROP AS
SELECT DISTINCT ON (f.new_key) f.new_key, f.content_type, f.bytes, f.fetched_at, f.not_found
FROM logo_fold f JOIN logo_touched t USING (new_key)
ORDER BY f.new_key,
         (f.bytes IS NOT NULL AND NOT f.not_found) DESC,
         octet_length(f.bytes) DESC NULLS LAST,
         f.fetched_at DESC;

-- Dry-run report.
SELECT (SELECT count(*) FROM logo_touched) AS merged_keys,
       (SELECT count(*) FROM logo_fold f JOIN logo_touched t USING (new_key)) AS rows_before,
       (SELECT count(*) FROM logo_winner WHERE bytes IS NOT NULL) AS keys_with_image;

DELETE FROM company_logos WHERE company_key IN (SELECT old_key FROM logo_fold f JOIN logo_touched t USING (new_key));
INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
SELECT new_key, content_type, bytes, fetched_at, not_found FROM logo_winner
WHERE length(new_key) BETWEEN 1 AND 120;

-- Domain overrides: move each to the normalised key, keeping the one already there.
INSERT INTO company_domains (company_key, domain, source, created_at)
SELECT company_key(company_key), domain, source, created_at FROM company_domains
WHERE company_key(company_key) <> company_key
ON CONFLICT (company_key) DO NOTHING;
DELETE FROM company_domains WHERE company_key(company_key) <> company_key;

SELECT count(*) AS logo_rows_after FROM company_logos;

ROLLBACK; -- change to COMMIT to apply
