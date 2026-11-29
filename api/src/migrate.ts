import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { config } from './config';
import { SELFHOST } from './selfhost/env';

const ROOT = path.join(__dirname, '..');
const MIGRATIONS_DIR = path.join(ROOT, 'migrations');

// The last migration that was applied by hand, before this runner existed.
// A database that already has tables but no schema_migrations record is
// assumed to be at this point.
const LAST_MANUAL_MIGRATION = '0008_cleaned_description.sql';

/**
 * Brings the database up to date and returns the migrations it ran. Called on
 * every boot (see index.ts), so deploying a new image can never leave the
 * code ahead of the schema.
 *
 * - Empty database: applies schema.sql, which already contains every migration. A self-host install (SELFHOST=1)
 *   applies schema.selfhost.sql instead: schema.sql with every migration replayed, dumped by
 *   scripts/selfhost-baseline.sh; its `-- baseline-through:` line names the last migration it holds, and the
 *   ones after it run as usual.
 * - Otherwise: applies each migrations/*.sql not yet recorded in
 *   schema_migrations, in name order, one transaction per file.
 *
 * Uses its own connection rather than the pool: a migration may legitimately
 * run longer than the pool's 10-second statement_timeout.
 */
export async function migrate(
  databaseUrl: string = config.databaseUrl, schemaFile = SELFHOST ? 'schema.selfhost.sql' : 'schema.sql'
): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 8000 });
  await client.connect();
  try {
    // Serialises concurrent boots; released when this connection ends.
    await client.query('SELECT pg_advisory_lock(727274)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    );

    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const applied = new Set<string>(
      (await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name)
    );
    const record = (name: string) => client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);

    if (applied.size === 0) {
      const jobsColumns = (
        await client.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'jobs'"
        )
      ).rows.map((r) => r.column_name);

      let baseline: string[];
      await client.query('BEGIN');
      if (jobsColumns.length === 0) {
        const sql = readFileSync(path.join(ROOT, schemaFile), 'utf-8');
        await client.query(sql);
        const through = /^-- baseline-through: (\S+)$/m.exec(sql)?.[1];
        baseline = through ? files.filter((f) => f <= through) : files;
      } else if (jobsColumns.includes('cleaned_description')) {
        baseline = files.filter((f) => f <= LAST_MANUAL_MIGRATION);
      } else {
        await client.query('ROLLBACK');
        throw new Error(
          `This database predates ${LAST_MANUAL_MIGRATION}. Apply migrations/0006 through 0008 with psql first, then restart.`
        );
      }
      for (const name of baseline) {
        await record(name);
        applied.add(name);
      }
      await client.query('COMMIT');
    }

    const ran: string[] = [];
    for (const name of files) {
      if (applied.has(name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(path.join(MIGRATIONS_DIR, name), 'utf-8'));
        await record(name);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      ran.push(name);
    }
    // Creates pgvector and the embedding tables once the server has the extension (0018); a no-op otherwise.
    await client.query('SELECT ensure_vector_schema()');
    return ran;
  } finally {
    await client.end();
  }
}
