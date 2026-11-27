-- 0094_qualified_function_refs: functions that call other functions by schema-qualified name, so they also work with
-- an empty search_path. pg_dump (and a restore through psql) runs with search_path = '': before this, every read of
-- jobs failed there ("function company_base(text) does not exist", while inlining the idx_jobs_active_company_key
-- expression), so a pg_dump of the database failed. Same results as before; SQL functions stay inlinable; no rewrite.
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION company_base(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN right(btrim(c), 1) = ')' THEN public.company_base_tagged(c) ELSE btrim(c) END
$$;
CREATE OR REPLACE FUNCTION company_key(c text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(public.company_base(c))
$$;
-- A trigger function is never inlined: pinning its search_path is enough (restores insert into jobs).
ALTER FUNCTION jobs_promote_cols() SET search_path = public;
