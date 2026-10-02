# Career Agent API - Database Queries

Useful SQL for administering the `career-agent-api` PostgreSQL database. Open a shell with:

```bash
docker exec -it $(docker compose ps -q postgres) psql -U careeragent -d careeragent
```

## Moderation

A job reported by three distinct clients is hidden from search (`is_flagged = true`) and an alert is sent to the admin channels. It stays hidden until one of the two statements below is run.

### Jobs waiting for review
```sql
SELECT j.id, j.company, j.title, COALESCE(j.apply_url, j.url) AS url, COUNT(r.*) AS reports
FROM jobs j JOIN job_reports r ON r.job_id = j.id
WHERE j.is_flagged = true AND j.status = 'active'
GROUP BY j.id ORDER BY MAX(r.created_at) DESC;
```

### Why a job was reported
```sql
SELECT reason, details, created_at
FROM job_reports
WHERE job_id = 'job_id_here'
ORDER BY created_at;
```

### Restore a job (the reports were wrong)
Clears the reports as well: with them left in place, the next single report would hide the job again.
```sql
BEGIN;
DELETE FROM job_reports WHERE job_id = 'job_id_here';
UPDATE jobs SET is_flagged = false WHERE id = 'job_id_here';
COMMIT;
```

### Confirm a job is gone (the reports were right)
```sql
UPDATE jobs SET status = 'expired' WHERE id = 'job_id_here';
```

## Job Data & Analytics

### Top 10 companies by active jobs
```sql
SELECT company, COUNT(*) AS job_count
FROM jobs
WHERE status = 'active' AND is_flagged = false
GROUP BY company
ORDER BY job_count DESC
LIMIT 10;
```

### Staging queue size
```sql
SELECT status, COUNT(*), pg_size_pretty(pg_total_relation_size('job_submissions')) AS table_size
FROM job_submissions
GROUP BY status;
```

### Applied migrations
```sql
SELECT name, applied_at FROM schema_migrations ORDER BY name;
```

Client IPs are not stored. `reporter_ip_hash`, `submitter_ip_hash` and similar columns hold an HMAC keyed by `IP_SALT`; they identify "the same client as before", not an address.
