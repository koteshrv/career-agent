-- Synthetic corpus for scripts/search-eval.ts: 4,000 jobs, deterministic (setseed). THROWAWAY DATABASE ONLY (it deletes every job first).
--   psql "$DATABASE_URL" -f scripts/search-eval-seed.sql
-- Word frequencies are chosen so the thin cases of the golden set exist: `apim` and `kafka` are rare (about 1% of titles), `azure` is
-- common (about 10%), `developer` / `engineer` are everywhere; 60% of jobs are in India (IN), the rest in the US.
SELECT setseed(0.42);
TRUNCATE jobs CASCADE;
INSERT INTO jobs (id, job_fingerprint, company, title, url, country_code, location, workplace_type, employment_type, ats_provider, structured_metadata, posted_at)
SELECT gen_random_uuid(), md5(i::text), 'Company ' || (i % 400), t.title, 'https://boards.greenhouse.io/eval/' || i,
       CASE WHEN random() < 0.6 THEN 'IN' ELSE 'US' END,
       CASE WHEN random() < 0.6 THEN (ARRAY['Pune', 'Bengaluru', 'Hyderabad', 'Mumbai'])[1 + (random() * 3)::int] || ', India' ELSE 'Austin, USA' END,
       'onsite', 'full_time', 'greenhouse',
       jsonb_build_object('tech_stack', to_jsonb(ARRAY[t.skill]), 'seniority', 'mid', 'yoe_min', 2, 'yoe_max', 6),
       NOW() - (random() * 60 || ' days')::interval
FROM generate_series(1, 4000) i
CROSS JOIN LATERAL (
  SELECT s.skill, (ARRAY['', 'Senior ', 'Lead '])[1 + (i % 3)] || s.skill || ' ' || (ARRAY['Developer', 'Engineer', 'Architect', 'Consultant', 'Analyst'])[1 + (i % 5)] AS title
  FROM (SELECT CASE
          WHEN r < 0.012 THEN 'APIM' WHEN r < 0.024 THEN 'Kafka' WHEN r < 0.034 THEN 'Rust' WHEN r < 0.14 THEN 'Azure'
          WHEN r < 0.30 THEN 'Python' WHEN r < 0.44 THEN 'Java' WHEN r < 0.56 THEN 'React' WHEN r < 0.68 THEN 'AWS'
          WHEN r < 0.80 THEN 'Kubernetes' WHEN r < 0.90 THEN 'Terraform' ELSE 'Data' END AS skill
        FROM (SELECT random() + 0 * i AS r) q) s
) t;
-- a few jobs with both rare words, in India and abroad
UPDATE jobs SET title = 'Azure APIM Engineer' WHERE job_fingerprint IN (SELECT md5(i::text) FROM generate_series(1, 3) i);
UPDATE jobs SET country_code = 'IN', location = 'Pune, India' WHERE title = 'Azure APIM Engineer';
ANALYZE jobs;
