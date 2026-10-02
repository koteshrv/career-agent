import { Pool } from 'pg';
import { config } from './config';

const pool = new Pool({
  connectionString: config.databaseUrl,
  // Postgres does the work, not Node: more connections than the database has
  // cores to serve only makes every query slower. Requests beyond this queue
  // for a connection (up to connectionTimeoutMillis) instead.
  max: config.dbPoolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: config.dbPoolTimeoutMs,
  // Guards against one runaway/hung query pinning a connection forever —
  // this is a shared crowdsourced API, so no single request's query should
  // be able to starve the pool for everyone else.
  statement_timeout: 10_000,
});

class PgStatement {
  queryText: string;
  params: any[];

  constructor(queryText: string, params: any[] = []) {
    // Convert ? to $1, $2, etc. for Postgres
    let counter = 1;
    this.queryText = queryText.replace(/\?/g, () => `$${counter++}`);
    this.params = params;
  }

  bind(...params: any[]) {
    return new PgStatement(this.queryText.replace(/\$\d+/g, '?'), params);
  }

  async first<T = any>(): Promise<T | null> {
    const res = await pool.query(this.queryText, this.params);
    return (res.rows[0] as T) || null;
  }

  async all<T = any>(): Promise<{ results: T[] }> {
    const res = await pool.query(this.queryText, this.params);
    return { results: res.rows as T[] };
  }

  async run(): Promise<{ success: boolean; meta: { changes: number } }> {
    const res = await pool.query(this.queryText, this.params);
    return { success: true, meta: { changes: res.rowCount ?? 0 } };
  }
}

// Exported for lifecycle handling (error listener, shutdown) and tests —
// queries should go through DB, not the pool directly.
export { pool };

export const DB = {
  prepare: (queryText: string) => new PgStatement(queryText),
  batch: async (statements: PgStatement[]) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results: { success: boolean; meta: { changes: number } }[] = [];
      for (const stmt of statements) {
        const res = await client.query(stmt.queryText, stmt.params);
        results.push({ success: true, meta: { changes: res.rowCount ?? 0 } });
      }
      await client.query('COMMIT');
      return results;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
};
