import { describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';

// test/setup.ts has already built the schema through migrate()'s fresh-install path.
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
});
