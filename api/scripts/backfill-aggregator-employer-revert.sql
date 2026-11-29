-- Undo scripts/backfill-aggregator-employer.sql: put the saved board names back (only where the row still holds the
-- value the backfill wrote), then drop the rows from the backup. Re-runnable.
UPDATE jobs j SET company = b.old_company, structured_metadata = j.structured_metadata - 'company_raw' FROM jobs_company_backfill_bak b WHERE j.id = b.job_id AND j.company = b.new_company;
DELETE FROM jobs_company_backfill_bak b USING jobs j WHERE j.id = b.job_id AND j.company = b.old_company;
SELECT count(*) AS still_backed_up FROM jobs_company_backfill_bak;
