import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';

// test/setup.ts has already built the schema through migrate()'s fresh-install path.
const migration = (name: string) => readFileSync(path.join(__dirname, '..', 'migrations', name), 'utf-8');
const HAS_VECTOR = (await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`)).rowCount === 1;

describe('migration runner', () => {
  it('records every migration on a fresh install and does nothing on the next boot', async () => {
    const recorded = await pool.query('SELECT name FROM schema_migrations ORDER BY name');
    expect(recorded.rows.map((r) => r.name)).toContain('0011_search_full_posting_text.sql');
    expect(await migrate()).toEqual([]);
  });

  it('upgrades a database that predates the runner, applying only what it is missing', async () => {
    // The shape production is in before this change: tables exist up to
    // migration 0008, nothing is recorded, and the newer objects are absent.
    await pool.query('DROP TABLE schema_migrations');
    await pool.query('ALTER TABLE jobs DROP COLUMN search_tsv');
    await pool.query('DROP INDEX idx_telemetry_reporter_job');
    await pool.query(
      `INSERT INTO hiring_telemetry (job_fingerprint, company_slug, applied_at, outcome, reporter_hash)
       VALUES ('f', 'acme', NOW(), 'GHOSTED', 'r'), ('f', 'acme', NOW(), 'GHOSTED', 'r')`
    );

    // Everything after 0008, in order (0012+ are the SaaS tables).
    const ran = await migrate();
    expect(ran.slice(0, 4)).toEqual([
      '0009_job_search_index.sql',
      '0010_funnel_one_report_per_job.sql',
      '0011_search_full_posting_text.sql',
      '0012_saas_accounts.sql',
    ]);
    expect(ran).toEqual([...ran].sort());

    const column = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'jobs' AND column_name = 'search_tsv'"
    );
    expect(column.rowCount).toBe(1);
    // 0016 is safe to run over a database that already has its objects.
    const indexes = await pool.query(
      `SELECT indexname FROM pg_indexes WHERE indexname IN
         ('idx_jobs_created_at', 'idx_jobs_company_trgm', 'idx_user_job_scores_unemailed', 'idx_sessions_expires')`
    );
    expect(indexes.rowCount).toBe(4);
    // The duplicate report was collapsed so the unique index could be built.
    const telemetry = await pool.query('SELECT COUNT(*)::int AS n FROM hiring_telemetry');
    expect(telemetry.rows[0].n).toBe(1);
    expect(await migrate()).toEqual([]);
  });

  it.runIf(HAS_VECTOR)('creates the embedding tables on a later boot once pgvector is there', async () => {
    // A database migrated while the server had no pgvector: 0018 is recorded, the tables are missing.
    await pool.query('DROP TABLE job_embeddings, profile_embeddings; DROP EXTENSION vector');
    expect(await migrate()).toEqual([]);
    const { rows } = await pool.query(`SELECT to_regclass('job_embeddings') AS j, to_regclass('profile_embeddings') AS p`);
    expect(rows[0]).toEqual({ j: 'job_embeddings', p: 'profile_embeddings' });
  });

  it('0020 turns search_tsv into a trigger-kept column and keeps every stored value', async () => {
    // Back to the 0019 shape: generated search_tsv (0011) plus 0019's BEFORE UPDATE trigger.
    await pool.query('DROP TRIGGER jobs_before_write ON jobs; DROP FUNCTION jobs_before_write()');
    await pool.query(migration('0011_search_full_posting_text.sql'));
    await pool.query(migration('0019_feed_updated_at.sql'));
    await pool.query("DELETE FROM schema_migrations WHERE name = '0020_jobs_search_tsv_trigger.sql'");
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, raw_description, cleaned_description, structured_metadata)
       SELECT gen_random_uuid(), 'm' || g, 'Acme ' || g, 'Engineer ' || g, 'https://x.example/' || g,
              'Python and Kubernetes posting ' || g, CASE WHEN g % 2 = 0 THEN 'Summary ' || g END,
              jsonb_build_object('skills', jsonb_build_array('go', 'rust'), 'level', g)
       FROM generate_series(1, 20) g`
    );
    const snapshot = async () =>
      (await pool.query("SELECT job_fingerprint, search_tsv::text AS tsv FROM jobs WHERE job_fingerprint LIKE 'm%' ORDER BY 1")).rows;
    const before = await snapshot();
    const fileBefore = (await pool.query("SELECT relfilenode FROM pg_class WHERE relname = 'jobs'")).rows[0].relfilenode;
    expect(before.every((r) => r.tsv.includes("'kubernet'"))).toBe(true);

    expect(await migrate()).toEqual(['0020_jobs_search_tsv_trigger.sql']);

    expect(await snapshot()).toEqual(before);
    const col = await pool.query(
      "SELECT attgenerated FROM pg_attribute WHERE attrelid = 'jobs'::regclass AND attname = 'search_tsv'"
    );
    expect(col.rows[0].attgenerated).toBe(''); // a plain column now
    expect((await pool.query("SELECT relfilenode FROM pg_class WHERE relname = 'jobs'")).rows[0].relfilenode).toBe(fileBefore); // no rewrite
    const triggers = await pool.query("SELECT tgname FROM pg_trigger WHERE tgrelid = 'jobs'::regclass AND NOT tgisinternal");
    expect(triggers.rows.map((r) => r.tgname).sort()).toEqual(['jobs_before_write', 'jobs_promote_cols']); // 0030 adds the second

    // The trigger's expression is the generated one, byte for byte: recomputing a row gives back its 0011 value.
    await pool.query("UPDATE jobs SET title = title || ' x' WHERE job_fingerprint LIKE 'm%'");
    await pool.query("UPDATE jobs SET title = left(title, -2) WHERE job_fingerprint LIKE 'm%'");
    expect(await snapshot()).toEqual(before);
    await pool.query("DELETE FROM jobs WHERE job_fingerprint LIKE 'm%'");
  });
});

describe('jobs_before_write', () => {
  const row = async (fp: string) =>
    (await pool.query('SELECT search_tsv::text AS tsv, updated_at, last_verified_at FROM jobs WHERE job_fingerprint = $1', [fp]))
      .rows[0];
  const insert = (fp: string) =>
    pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, raw_description, structured_metadata)
       VALUES (gen_random_uuid(), $1::text, 'Acme', 'Backend Engineer', 'https://x.example/' || $1::text, 'We use Python.', '{"skills": ["terraform"]}')`,
      [fp]
    );
  const age = (fp: string) => pool.query("UPDATE jobs SET updated_at = now() - INTERVAL '1 day' WHERE job_fingerprint = $1", [fp]);

  it('fills search_tsv on insert, from every source field', async () => {
    await insert('t1');
    const { tsv } = await row('t1');
    for (const word of ["'acm'", "'backend'", "'python'", "'terraform'"]) expect(tsv).toContain(word);
  });

  it('recomputes search_tsv when the title changes, and bumps updated_at', async () => {
    await insert('t2');
    await age('t2');
    const old = await row('t2');
    await pool.query("UPDATE jobs SET title = 'Data Scientist' WHERE job_fingerprint = 't2'");
    const now = await row('t2');
    expect(now.tsv).toContain("'scientist'");
    expect(now.tsv).not.toContain("'backend'");
    expect(now.updated_at.getTime()).toBeGreaterThan(old.updated_at.getTime());
  });

  it('leaves search_tsv and updated_at alone on a re-verification', async () => {
    await insert('t3');
    await age('t3');
    const old = await row('t3');
    await pool.query("UPDATE jobs SET last_verified_at = now() + INTERVAL '1 hour' WHERE job_fingerprint = 't3'");
    const now = await row('t3');
    expect(now.last_verified_at.getTime()).toBeGreaterThan(old.last_verified_at.getTime());
    expect(now.tsv).toBe(old.tsv);
    expect(now.updated_at).toEqual(old.updated_at);
  });

  it('bumps updated_at on a status change without recomputing search_tsv', async () => {
    await insert('t4');
    await age('t4');
    await pool.query("UPDATE jobs SET search_tsv = to_tsvector('sentinel') WHERE job_fingerprint = 't4'"); // marks the stored value
    const old = await row('t4');
    await pool.query("UPDATE jobs SET status = 'expired' WHERE job_fingerprint = 't4'");
    const now = await row('t4');
    expect(now.updated_at.getTime()).toBeGreaterThan(old.updated_at.getTime());
    expect(now.tsv).toBe(old.tsv);
  });
});
