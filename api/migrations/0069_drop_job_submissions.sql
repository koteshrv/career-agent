-- POST /v1/jobs and its staging table are gone: the seeder loads straight into Postgres (scripts/push_global.py).
DROP TABLE IF EXISTS job_submissions;
