import { once } from 'node:events';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';

/**
 * Runs before each test file is loaded. Everything below MUST set
 * process.env as plain top-level statements, with no static import of
 * anything under ../src — src/config.ts reads the environment at import
 * time, so importing it before these assignments would configure the Pool
 * and Redis client from the wrong values. The app's modules are reached only
 * via dynamic import() inside the hooks below.
 *
 * WARNING: the suite drops and recreates the `public` schema of whatever
 * DATABASE_URL points at. Use a throwaway database.
 */

process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
process.env.ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'http://localhost:5173';
// Arbitrary header name — the point of TRUSTED_IP_HEADER being configurable
// is that it isn't tied to any specific proxy/vendor, so the tests don't
// exercise a real one either. See getTrustedClientIp in src/app.ts.
process.env.TRUSTED_IP_HEADER = process.env.TRUSTED_IP_HEADER || 'x-trusted-client-ip';

/**
 * Rebuilds the database through the same path a fresh production boot takes
 * (src/migrate.ts applying schema.sql), once per test file. Dropping the
 * whole schema rather than individual tables keeps every constraint intact:
 * dropping tables one by one with CASCADE silently strips the foreign keys
 * of whatever tables are left behind.
 */
beforeAll(async () => {
  const { pool } = await import('../src/db');
  const { migrate } = await import('../src/migrate');
  const { redis } = await import('../src/redis');

  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate();
  // The client rejects commands until it is connected (enableOfflineQueue is
  // off), and a rejected rate-limit check allows the request.
  if (redis.status !== 'ready') await once(redis, 'ready');
  // Rate-limit counters outlive a test run by up to a day. Left in place, a
  // second run inside the same window starts with part of each budget spent.
  const counters = await redis.keys('ratelimit:*');
  if (counters.length > 0) await redis.del(...counters);
}, 30_000);

// The warm cache keeps a Redis copy (warm:*, src/warm.ts) that resetWarm() does not touch: a search answered in one test, or in an
// earlier run, would be served to the next test that asks the same question over different rows.
beforeEach(async () => {
  const { redis } = await import('../src/redis');
  if (redis.status !== 'ready') return;
  const warm = await redis.keys('warm:*');
  if (warm.length > 0) await redis.del(...warm);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  const { pool, bgPool } = await import('../src/db');
  const { redis } = await import('../src/redis');
  await pool.end();
  await bgPool.end();
  redis.disconnect();
});
