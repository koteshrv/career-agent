-- 0073_drop_redundant_jobs_indexes: idx_jobs_fingerprint duplicates the UNIQUE constraint's own index on job_fingerprint, and
-- idx_jobs_status_active holds one constant key. Both only cost writes. Idempotent. Replica first (DDL does not replicate).
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS idx_jobs_fingerprint;
DROP INDEX IF EXISTS idx_jobs_status_active;
