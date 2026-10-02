-- Migration: one funnel report per reporter per job
--
-- Problem: POST /v1/telemetry/funnel inserted a new row on every call, so one
-- client repeating the same request could set any company's published
-- ghost score.
--
-- Fix: (reporter_hash, job_fingerprint) is unique; a repeat report updates
-- the existing row instead (an application's outcome legitimately changes
-- over time). Existing duplicates are collapsed to the most recent row first,
-- since the unique index cannot be built while they exist.

DELETE FROM hiring_telemetry a
USING hiring_telemetry b
WHERE a.reporter_hash = b.reporter_hash
  AND a.job_fingerprint = b.job_fingerprint
  AND (a.created_at, a.id) < (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_telemetry_reporter_job ON hiring_telemetry(reporter_hash, job_fingerprint);
