-- One-off: replace the BOARD name stored in jobs.company by aggregator/VC boards ('Sequoia Capital (portfolio)',
-- getro / consider jobs) with the real employer. Not run automatically.
--
-- Input: a CSV `url,company` of real employers per job URL, from career-agent-seeder/scripts/employer_map.py
-- (re-reads the getro/consider boards; the DB itself does not hold the employer).
--
--   psql "$DATABASE_URL" -v map=/path/employer_map.csv -f scripts/backfill-aggregator-employer.sql
--
-- Idempotent: only rows whose company still differs from the mapped name are touched, and the first old value is kept
-- in jobs_company_backfill_bak (never overwritten). Reversible: scripts/backfill-aggregator-employer-revert.sql.
-- Only rows on an aggregator board (ats_provider getro/consider AND a '(portfolio' name) are eligible.
-- Triggers refresh search_tsv per row, so on a large table run it in slices (-v lim=5000, repeat until UPDATE 0).

\set ON_ERROR_STOP on
\if :{?lim}
\else
  \set lim 100000000
\endif

CREATE TABLE IF NOT EXISTS jobs_company_backfill_bak (
  job_id uuid PRIMARY KEY, old_company text NOT NULL, new_company text NOT NULL, run_at timestamptz NOT NULL DEFAULT now()
);

CREATE TEMP TABLE employer_map (url text, company text);
-- \copy does not expand variables, so build the command first
\set cp '\\copy employer_map FROM ' :'map' ' WITH (FORMAT csv, HEADER true)'
:cp

CREATE TEMP TABLE todo AS
SELECT j.id, j.company AS old_company, btrim(m.company) AS new_company
FROM jobs j JOIN (SELECT DISTINCT ON (url) url, company FROM employer_map WHERE btrim(coalesce(company, '')) <> '') m ON m.url = j.url
WHERE j.ats_provider IN ('getro', 'consider') AND j.company ~* '\(\s*portfolio'
  AND btrim(m.company) <> j.company AND btrim(m.company) !~* '\(\s*portfolio'
LIMIT :lim;

INSERT INTO jobs_company_backfill_bak (job_id, old_company, new_company) SELECT id, old_company, new_company FROM todo ON CONFLICT DO NOTHING;
-- the board stays as attribution: structured_metadata.company_raw, as freshness.py writes it for new rows
UPDATE jobs j SET company = t.new_company, structured_metadata = j.structured_metadata || jsonb_build_object('company_raw', t.old_company) FROM todo t WHERE j.id = t.id;
SELECT count(*) AS updated FROM todo;
