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

## Admin Analytics & Product Events

### Active users in window (e.g. 5 minutes)
```sql
WITH active_sessions AS (
  SELECT user_id, max(last_seen_at) AS last_seen
  FROM sessions
  WHERE last_seen_at > now() - interval '5 minutes' AND expires_at > now()
  GROUP BY user_id
),
active_events AS (
  SELECT DISTINCT ON (user_id) user_id, at AS last_event_at, name AS last_event
  FROM product_events
  WHERE user_id IS NOT NULL AND at > now() - interval '5 minutes'
  ORDER BY user_id, at DESC
)
SELECT u.id, u.email, GREATEST(s.last_seen, e.last_event_at) AS last_seen_at, e.last_event, e.last_event_at
FROM users u
LEFT JOIN active_sessions s ON s.user_id = u.id
LEFT JOIN active_events e ON e.user_id = u.id
WHERE u.deleted_at IS NULL AND (s.user_id IS NOT NULL OR e.user_id IS NOT NULL)
ORDER BY last_seen_at DESC LIMIT 100;
```

### AI Usage Credits (Weighted, Handling Legacy & Refunds)
```sql
SELECT COALESCE(u.email, '(system)') AS "group",
       COUNT(*)::int AS requests,
       COALESCE(SUM(COALESCE(r.credits_q::float / 4,
         CASE
           WHEN r.status <> 'ok' THEN 0
           WHEN r.feature = 'ai_tailor' THEN 1.0
           WHEN r.feature IN ('ai_evaluate', 'ai_drafts', 'ai_resume_import') THEN 0.5
           WHEN r.feature IN ('draft_answer', 'autofill_map') THEN 0.25
           ELSE 0
         END
       )), 0)::float AS credits
FROM ai_requests r LEFT JOIN users u ON u.id = r.user_id
WHERE r.created_at >= now() - interval '7 days'
GROUP BY 1 ORDER BY requests DESC LIMIT 50;
```
