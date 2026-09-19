# Career Agent API - Database Queries

This document contains useful SQL queries for administering the `career-agent-api` PostgreSQL database.

## 💼 Job Data & Analytics

### View Recently Flagged Jobs
```sql
SELECT id, company, title, is_flagged, created_at 
FROM jobs 
WHERE is_flagged = true 
ORDER BY created_at DESC;
```

### Un-flag a False Positive Job
```sql
UPDATE jobs SET is_flagged = false WHERE id = 'job_id_here';
```

### Top 10 Most Frequent Companies Scraped
```sql
SELECT company, COUNT(*) as job_count 
FROM jobs 
GROUP BY company 
ORDER BY job_count DESC 
LIMIT 10;
```

### Find Who Uploaded a Specific Job
If you find a spam job in the system, you can trace it back to the exact IP that pushed it.
```sql
SELECT uploader_ip, title, company 
FROM jobs
WHERE id = 'job_id_here';
```

### Analyze Why a Job Was Reported
```sql
SELECT reason, created_at, reporter_ip
FROM job_reports
WHERE job_id = 'job_id_here';
```
