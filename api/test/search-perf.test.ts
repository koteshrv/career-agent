import { describe, expect, it } from 'vitest';
import { DB, firstWithinBudget, pool } from '../src/db';

/** The helpers that keep a slow result count from holding a search back (see countMatches in src/app.ts). */
describe('time-boxed queries', () => {
  it('allUsingIndex cancels a query past its budget (SQLSTATE 57014) and the pool stays usable', async () => {
    await expect(DB.prepare('SELECT pg_sleep(1)').allUsingIndex({ timeoutMs: 30 })).rejects.toMatchObject({ code: '57014' });
    expect((await DB.prepare('SELECT 1 AS one').allUsingIndex({ timeoutMs: 1000 })).results[0].one).toBe(1);
    // SET LOCAL ended with the transaction: the next user of the connection has no budget.
    expect((await DB.prepare('SELECT pg_sleep(0.1), 2 AS two').all()).results[0].two).toBe(2);
  });

  it('firstWithinBudget falls through cancelled attempts, gives up with null, and rethrows real errors', async () => {
    const slow = () => DB.prepare('SELECT pg_sleep(1)').allUsingIndex({ timeoutMs: 30 });
    const fast = () => DB.prepare('SELECT 7 AS n').allUsingIndex({ timeoutMs: 1000, bitmapOnly: true });
    expect((await firstWithinBudget([slow, fast]))?.results[0].n).toBe(7);
    expect(await firstWithinBudget([slow, slow])).toBeNull();
    await expect(firstWithinBudget([() => DB.prepare('SELECT nope FROM nowhere').all()])).rejects.toMatchObject({ code: '42P01' });
  });
});

describe('idx_jobs_visible_sort', () => {
  it('exists, partial on the visible jobs, and serves the posting-age range', async () => {
    const { rows } = await pool.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_jobs_visible_sort'");
    expect(rows[0].indexdef).toMatch(/COALESCE\(posted_at, created_at\)/);
    expect(rows[0].indexdef).toMatch(/hidden_reason IS NULL/);
    // With enough rows for the planner to care, a range on the sort key reads the index, not the table.
    await pool.query(`INSERT INTO jobs (id, job_fingerprint, company, title, url, posted_at)
      SELECT gen_random_uuid(), md5(g::text) || md5(g::text), 'C' || g % 50, 'Sales ' || g, 'https://x/' || g, NOW() - (g || ' hours')::interval
      FROM generate_series(1, 20000) g`);
    await pool.query('ANALYZE jobs');
    const plan = (await pool.query(`EXPLAIN SELECT id FROM jobs WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL
      AND COALESCE(posted_at, created_at) >= NOW() - INTERVAL '2 days'`)).rows.map((r) => r['QUERY PLAN']).join('\n');
    expect(plan).toContain('idx_jobs_visible_sort');
  });
});
