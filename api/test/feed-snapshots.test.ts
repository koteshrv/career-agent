import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { refreshFeedSnapshots, snapKeyFor } from '../src/feedSnapshots';
import { resetWarmEverywhere } from './helpers';

/** Feed snapshots (src/feedSnapshots.ts): same pages as the live query, fallbacks, idempotent refresh, cron auth. */
const CRON = { 'x-cron-token': 'cron-secret' };
const KEY = { 'x-api-key': 'snap-test-key' };
const get = async (qs: string) => (await app.inject({ method: 'GET', url: `/v1/jobs?${qs}`, headers: KEY })).json();
const ids = (r: any) => r.jobs.map((j: any) => j.id);

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
  config.loadtestApiKey = 'snap-test-key';
});
beforeEach(async () => {
  await resetWarmEverywhere();
  await pool.query('TRUNCATE jobs, feed_snapshot_meta, feed_snapshot_rows CASCADE');
  // Skewed: a few big employers, grouped duplicates, three countries (+ null-country India by location), three workplace types,
  // postings from 1 minute to 40 days old, some closed or hidden.
  await pool.query(`INSERT INTO jobs (id, job_fingerprint, company, title, location, url, workplace_type, country_code, status, posted_at, group_id, structured_metadata)
    SELECT gen_random_uuid(), md5(g::text) || md5(g::text), 'Co ' || (g * g % 23), 'Dev ' || g,
           CASE WHEN g % 11 = 0 THEN 'Pune' ELSE 'City ' || g % 5 END,
           'https://x/' || g, (ARRAY['onsite','onsite','hybrid','remote'])[1 + g % 4],
           (ARRAY['IN','IN','IN','US','GB'])[1 + g % 5] , CASE WHEN g % 40 = 0 THEN 'expired' ELSE 'active' END,
           NOW() - ((g * g % 57600) || ' minutes')::interval, CASE WHEN g % 6 = 0 THEN 'grp' || (g / 4) END,
           CASE WHEN g % 31 = 0 THEN '{"hidden_reason":"dup"}'::jsonb ELSE '{}'::jsonb END
    FROM generate_series(1, 900) g`);
  await pool.query(`UPDATE jobs SET country_code = NULL, location = 'Pune, India' WHERE title IN ('Dev 15', 'Dev 30')`);
  await pool.query('ANALYZE jobs');
});

const COMBOS = ['country=IN', 'country=US&workplace_type=remote', 'country=IN&posted_within_days=7', 'country=GB&workplace_type=hybrid&posted_within_days=30',
  'workplace_type=onsite', 'country=IN&posted_within_days=1&workplace_type=remote',
  'country=IN&location=Pune', 'country=IN&location=pune&workplace_type=remote&posted_within_days=30', 'country=IN&location=Pune,%20India&posted_within_days=7'];
const PAGES = [0, 20, 40];

describe('feed snapshots', () => {
  it('serves the same ordered pages, has_more and total as the live query (pages 1-3, several filter sets)', async () => {
    const live: Record<string, any> = {};
    for (const c of COMBOS) for (const o of PAGES) live[`${c}@${o}`] = await get(`${c}&limit=20&offset=${o}`);
    expect(await pool.query('SELECT 1 FROM feed_snapshot_meta')).toHaveProperty('rowCount', 0);
    const run = await refreshFeedSnapshots({ budgetMs: 120_000 });
    expect(run).toMatchObject({ failed: 0, remaining: 0 });
    await resetWarmEverywhere();
    for (const c of COMBOS) for (const o of PAGES) {
      const snap = await get(`${c}&limit=20&offset=${o}`);
      const want = live[`${c}@${o}`];
      expect(ids(snap), `${c}@${o}`).toEqual(ids(want));
      expect(snap.jobs).toEqual(want.jobs); // every card field, group_size and group_locations too
      expect({ ...snap, jobs: 0 }).toEqual({ ...want, jobs: 0 });
    }
    expect(ids(live['country=IN@0']).length).toBe(20);
  });

  it('is really read from the snapshot, and falls back live when it is older than the bound or the key is not snapshot-able', async () => {
    await refreshFeedSnapshots({ budgetMs: 120_000 });
    const q = 'country=IN&limit=20';
    const liveIds = ids(await get(q));
    // Swap the first two ranks in the stored list: the snapshot path must show it.
    for (const [from, to] of [[0, -1], [1, 0], [-1, 1]]) await pool.query(`UPDATE feed_snapshot_rows SET pos = $2 WHERE key = 'IN||0' AND pos = $1`, [from, to]);
    await resetWarmEverywhere();
    expect(ids(await get(q)).slice(0, 2)).toEqual([liveIds[1], liveIds[0]]);
    // Stale (older than 30 min): the live order is back.
    await pool.query(`UPDATE feed_snapshot_meta SET built_at = NOW() - INTERVAL '31 minutes'`);
    await resetWarmEverywhere();
    expect(ids(await get(q))).toEqual(liveIds);
    // Not snapshot-able: a city, a keyword, past the depth, other order. The swap never shows.
    await pool.query(`UPDATE feed_snapshot_meta SET built_at = NOW()`);
    await resetWarmEverywhere();
    expect(ids(await get('country=IN&location=Atlantis&limit=20'))).toHaveLength(0);
    expect(snapKeyFor({ qTerms: [], countries: ['IN'], sort: 'diverse', limit: 20, offset: 0 })).toBe('IN||0');
    expect(snapKeyFor({ qTerms: ['a'], countries: ['IN'], sort: 'relevance', limit: 20, offset: 0 })).toBeNull();
    expect(snapKeyFor({ qTerms: [], countries: ['IN'], city: 'Pune', sort: 'diverse', limit: 20, offset: 0 })).toBe('IN||0|pune');
    expect(snapKeyFor({ qTerms: [], countries: ['IN'], city: 'Atlantis', sort: 'diverse', limit: 20, offset: 0 })).toBeNull();
    expect(snapKeyFor({ qTerms: [], countries: ['US'], city: 'Pune', sort: 'diverse', limit: 20, offset: 0 })).toBeNull();
    expect(snapKeyFor({ qTerms: [], countries: ['IN', 'US'], sort: 'diverse', limit: 20, offset: 0 })).toBeNull();
    expect(snapKeyFor({ qTerms: [], countries: ['IN'], postedWithinDays: 3, sort: 'diverse', limit: 20, offset: 0 })).toBeNull();
    expect(snapKeyFor({ qTerms: [], countries: ['IN'], sort: 'diverse', limit: 50, offset: 1960 })).toBeNull();
    expect(snapKeyFor({ qTerms: [], countries: ['IN'], sort: 'recent', limit: 20, offset: 0 })).toBeNull();
  });

  it('drops jobs closed since the snapshot was built', async () => {
    await refreshFeedSnapshots({ budgetMs: 120_000 });
    const first = ids(await get('country=IN&limit=20'))[0];
    await pool.query(`UPDATE jobs SET status = 'expired' WHERE id = $1`, [first]);
    await resetWarmEverywhere();
    expect(ids(await get('country=IN&limit=20'))).not.toContain(first);
  });

  it('refresh is idempotent: an unchanged list is not rewritten, a changed one is', async () => {
    const a = await refreshFeedSnapshots({ budgetMs: 120_000 });
    expect(a!.rewritten).toBe(a!.refreshed);
    const before = (await pool.query('SELECT count(*)::int AS n, md5(string_agg(key || pos || job_id, \',\' ORDER BY key, pos)) AS h FROM feed_snapshot_rows')).rows[0];
    const b = await refreshFeedSnapshots({ budgetMs: 120_000, minAgeMs: 0 });
    expect(b).toMatchObject({ refreshed: a!.refreshed, rewritten: 0, failed: 0 });
    expect((await pool.query('SELECT count(*)::int AS n, md5(string_agg(key || pos || job_id, \',\' ORDER BY key, pos)) AS h FROM feed_snapshot_rows')).rows[0]).toEqual(before);
    await pool.query(`INSERT INTO jobs (id, job_fingerprint, company, title, url, workplace_type, country_code, posted_at) VALUES (gen_random_uuid(), repeat('a', 64), 'New Co', 'Fresh', 'https://x/new', 'remote', 'IN', NOW())`);
    expect((await refreshFeedSnapshots({ budgetMs: 120_000, minAgeMs: 0 }))!.rewritten).toBeGreaterThan(0);
    // minAgeMs: keys refreshed a moment ago are not due.
    expect(await refreshFeedSnapshots({ budgetMs: 120_000 })).toMatchObject({ due: 0, refreshed: 0 });
  });

  it('the time budget stops a pass, the next one carries on with the stalest', async () => {
    const part = await refreshFeedSnapshots({ budgetMs: 0 });
    expect(part).toMatchObject({ refreshed: 1, failed: 0 });
    expect(part!.remaining).toBe(part!.due - 1);
    expect(await refreshFeedSnapshots({ budgetMs: 0 })).toMatchObject({ due: part!.due - 1, refreshed: 1 });
  });

  it('POST /v1/cron/feed-snapshots needs the cron token', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/cron/feed-snapshots' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/v1/cron/feed-snapshots', headers: { 'x-cron-token': 'wrong' } })).statusCode).toBe(404);
    const ok = await app.inject({ method: 'POST', url: '/v1/cron/feed-snapshots?budget_ms=1', headers: CRON });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toHaveProperty('keys');
  });
});
