import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';

// schema.selfhost.sql (scripts/selfhost-baseline.sh) must build the same database as schema.sql + every migration.
// Two scratch databases on the throwaway server DATABASE_URL points at (never a live one: see AGENTS.md).
const ROOT = path.join(__dirname, '..');
const HAS_VECTOR = (await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`)).rowCount === 1;
const urlFor = (db: string) => { const u = new URL(process.env.DATABASE_URL!); u.pathname = `/${db}`; return u.toString(); };
const DBS = ['selfhost_replay', 'selfhost_baseline'];

async function fresh(db: string): Promise<Client> {
  await pool.query(`DROP DATABASE IF EXISTS ${db}`);
  await pool.query(`CREATE DATABASE ${db}`);
  const c = new Client({ connectionString: urlFor(db) });
  await c.connect();
  return c;
}

// Tables with their columns and types, indexes and functions: what the two paths must agree on.
async function shape(c: Client) {
  const q = async (sql: string) => (await c.query(sql)).rows.map((r) => Object.values(r).join(' '));
  return {
    columns: await q(`SELECT table_name, column_name, data_type, is_nullable, coalesce(column_default, '') FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name <> 'schema_migrations' ORDER BY 1, 2`),
    indexes: await q(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY 1, 2`),
    functions: await q(`SELECT p.proname, pg_get_function_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public' AND p.prokind = 'f' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') ORDER BY 1, 2`),
    seeds: await q(`SELECT (SELECT count(*) FROM company_tier), (SELECT count(*) FROM billing_prices), (SELECT count(*) FROM company_logo_overrides)`),
  };
}

afterAll(async () => { for (const db of DBS) await pool.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); });

describe.runIf(HAS_VECTOR)('schema.selfhost.sql', () => {
  it('applies cleanly to an empty database and matches schema.sql + every migration', async () => {
    const replay = await fresh(DBS[0]);
    await replay.query(readFileSync(path.join(ROOT, 'schema.sql'), 'utf-8'));
    for (const f of readdirSync(path.join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) {
      await replay.query('BEGIN');
      await replay.query(readFileSync(path.join(ROOT, 'migrations', f), 'utf-8'));
      await replay.query('COMMIT');
    }
    await replay.query('SELECT ensure_vector_schema()');

    (await fresh(DBS[1])).end();
    const ran = await migrate(urlFor(DBS[1]), 'schema.selfhost.sql');
    const baseline = new Client({ connectionString: urlFor(DBS[1]) });
    await baseline.connect();
    try {
      expect(await shape(baseline)).toEqual(await shape(replay));
      // Every migration is recorded (the ones after the baseline ran), and the next boot does nothing.
      const recorded = (await baseline.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name).sort();
      expect(recorded).toEqual(readdirSync(path.join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort());
      expect(ran.every((f) => recorded.includes(f))).toBe(true);
      expect(await migrate(urlFor(DBS[1]), 'schema.selfhost.sql')).toEqual([]);
      // The search_path pg_dump sets is not left behind, and jobs reads with an empty one (0094).
      await baseline.query(`SET search_path = ''; SELECT count(*) FROM public.jobs; RESET search_path`);
    } finally {
      await baseline.end();
      await replay.end();
    }
  }, 120_000);
});
