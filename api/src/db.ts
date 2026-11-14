import { Pool } from 'pg';
import { config } from './config';

const poolOptions = {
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
  statement_timeout: config.dbStatementTimeoutMs,
  // Short queries only: compiling a plan costs more than it saves here, most of all on the Pi's cores.
  options: '-c jit=off',
};

const pool = new Pool(poolOptions);
// Long cron scans (stats rollup, embedding) hold a connection for minutes: they get their own small pool so they
// cannot take the 10 request connections away from live traffic.
const bgPool = new Pool({ ...poolOptions, max: config.dbBgPoolMax });
// Read-only anonymous routes use this one. Without READ_DATABASE_URL it IS the primary pool.
const readPool = config.readDatabaseUrl
  ? new Pool({ ...poolOptions, connectionString: config.readDatabaseUrl, max: config.dbReadPoolMax })
  : pool;

class PgStatement {
  queryText: string;
  params: any[];
  private db: Pool;

  constructor(queryText: string, params: any[] = [], db: Pool = pool) {
    this.db = db;
    // Convert ? to $1, $2, etc. for Postgres
    let counter = 1;
    this.queryText = queryText.replace(/\?/g, () => `$${counter++}`);
    this.params = params;
  }

  bind(...params: any[]) {
    return new PgStatement(this.queryText.replace(/\$\d+/g, '?'), params, this.db);
  }

  async first<T = any>(): Promise<T | null> {
    const res = await this.db.query(this.queryText, this.params);
    return (res.rows[0] as T) || null;
  }

  async all<T = any>(): Promise<{ results: T[] }> {
    const res = await this.db.query(this.queryText, this.params);
    return { results: res.rows as T[] };
  }

  /**
   * Like all(), but with sequential scans disabled for this one query, so the
   * planner has to use an index. For full-text search: the planner does not
   * count the cost of reading each row's stored search vector, so for a broad
   * search it prefers a sequential scan that is in fact 15-25 times slower
   * than the GIN index (measured: 750 ms against 50 ms on 39,000 jobs).
   * SET LOCAL lasts only until the transaction ends.
   */
  /** Like all(), but this one query may run up to `timeoutMs` instead of the pool's 10 s: for a background refresh of a big aggregate. */
  async allSlow<T = any>(timeoutMs: number): Promise<{ results: T[] }> {
    const client = await this.db.connect();
    try {
      await client.query(`BEGIN; SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`);
      const res = await client.query(this.queryText, this.params);
      await client.query('COMMIT');
      return { results: res.rows as T[] };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async allUsingIndex<T = any>(opts: { timeoutMs?: number; bitmapOnly?: boolean } = {}): Promise<{ results: T[] }> {
    const client = await this.db.connect();
    try {
      // timeoutMs: cancelled server-side after that long (SQLSTATE 57014); bitmapOnly: no plain index scans, so a GIN
      // search reads only its matches instead of walking a whole btree.
      await client.query(`BEGIN; SET LOCAL enable_seqscan = off${opts.bitmapOnly ? '; SET LOCAL enable_indexscan = off' : ''}${opts.timeoutMs ? `; SET LOCAL statement_timeout = ${Math.floor(opts.timeoutMs)}` : ''}`);
      const res = await client.query(this.queryText, this.params);
      await client.query('COMMIT');
      return { results: res.rows as T[] };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async run(): Promise<{ success: boolean; meta: { changes: number } }> {
    const res = await this.db.query(this.queryText, this.params);
    return { success: true, meta: { changes: res.rowCount ?? 0 } };
  }
}

/**
 * The first attempt that finishes inside its own time budget, or null when every one is cancelled (SQLSTATE 57014,
 * statement_timeout). Any other error is thrown. For answers that are nice to have, like a result count.
 */
export async function firstWithinBudget<T>(attempts: Array<() => Promise<T>>): Promise<T | null> {
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (err: any) {
      if (err?.code !== '57014') throw err;
    }
  }
  return null;
}

// Exported for lifecycle handling (error listener, shutdown) and tests —
// queries should go through DB, not the pool directly.
export { pool, readPool, bgPool };

export const DB = {
  prepare: (queryText: string) => new PgStatement(queryText),
  // Same, on the read replica (the primary when none is configured). Only for anonymous-safe reads that no
  // same-request write feeds.
  read: (queryText: string) => new PgStatement(queryText, [], readPool),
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
