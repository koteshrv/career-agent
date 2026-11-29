-- 0077: one company key. Ingest leaves ATS tenant tags on names ('Cisco (cisco)', 'Pwc (Nonpublic Postings)'), so one
-- employer was several GROUP BY keys. company_base() drops a trailing "(tag)" that repeats the name, holds a '.' or '/',
-- is a slug or code, names a careers site, or is the initials of the name (LVHN); company_key() is its lower case. Same rules as src/companyName.ts
-- (test/company-key.test.ts runs both over one table of cases): change them together.
--
-- The index serves the default feed and /v1/companies, which group by company_key(company). Like 0039 it cannot be
-- CONCURRENTLY inside the runner's transaction: on a large deployment build it by hand first with the same statement plus
-- CONCURRENTLY, and IF NOT EXISTS makes this a no-op.

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION company_base_tagged(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p.tag IS NOT NULL AND p.base <> '' AND (
           p.tag = '' OR p.tag ~ '[./]|^[a-z0-9]+([-_][a-z0-9]+)+$|^[a-z]{0,3}_?[0-9]{3,}$|careers?|postings?|portfolio|external|\y(jobs|portal|internal|experienced)\y'
           OR p.a = p.b
           OR (length(p.b) >= 3 AND starts_with(p.a, p.b))
           OR (length(p.a) >= 3 AND starts_with(p.b, p.a))
           OR (length(p.b) >= 2 AND p.b = regexp_replace(regexp_replace(lower(p.base), '^[^a-z0-9]+', ''), '([a-z0-9])[a-z0-9]*[^a-z0-9]*', '\1', 'g'))
         ) THEN p.base ELSE p.fullname END
  FROM (
    SELECT f.fullname, btrim(left(f.fullname, length(f.fullname) - length(t.rawtag) - 2)) AS base, lower(btrim(t.rawtag)) AS tag,
           regexp_replace(lower(left(f.fullname, length(f.fullname) - length(t.rawtag) - 2)), '[^a-z0-9]', '', 'g') AS a,
           regexp_replace(lower(t.rawtag), '[^a-z0-9]', '', 'g') AS b
    FROM (SELECT btrim(c) AS fullname) f
    LEFT JOIN LATERAL (SELECT substring(f.fullname from '\(([^()]*)\)$') AS rawtag) t ON true
  ) p
$$;

-- Only a name ending in ')' can carry a tag: the other nine in ten skip the regexes.
CREATE OR REPLACE FUNCTION company_base(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN right(btrim(c), 1) = ')' THEN company_base_tagged(c) ELSE btrim(c) END
$$;

CREATE OR REPLACE FUNCTION company_key(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(company_base(c))
$$;

CREATE INDEX IF NOT EXISTS idx_jobs_active_company_key ON jobs (company_key(company), posted_at DESC NULLS LAST, created_at DESC)
  INCLUDE (company, id, hidden_reason, country_code) WHERE status = 'active' AND is_flagged = false;
