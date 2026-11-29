import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.SELFHOST = '1';
  process.env.TELEMETRY = 'off';
  process.env.RANK_LAG_S = '0';
  process.env.SELFHOST_DATA_DIR = `${process.env.TMPDIR || '/tmp'}/selfhost-rank-${process.pid}-${Date.now()}`;
});

import app from '../src/app';
import { pool } from '../src/db';
import { bootSelfhost } from '../src/selfhost';
import { LOCAL_USER } from '../src/selfhost/auth';
import { refreshRankIfStale } from '../src/selfhost/rankFresh';
import { runRankTick } from '../src/saas/rank-build';

const HOST = 'localhost:8080', PAGE = 'http://localhost:8080';
let cookie = '';
const call = (method: 'GET' | 'PUT' | 'POST', url: string, body?: object) => app.inject({
  method, url, headers: { host: HOST, origin: PAGE, cookie, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
  ...(method === 'GET' ? {} : { payload: JSON.stringify(body ?? {}) }),
});
const addJobs = async (n: number, from: number, minutesAgo: number) => {
  for (let i = from; i < from + n; i++) {
    await pool.query(
      `INSERT INTO jobs (id, job_fingerprint, company, title, location, country_code, url, status, raw_description, structured_metadata, created_at)
       VALUES (gen_random_uuid(), $1, 'Acme', $2, 'Hyderabad, India', 'IN', $3, 'active', 'Go backend services on PostgreSQL in Hyderabad.',
               '{"tech_stack": ["Go", "PostgreSQL"], "cities": ["Hyderabad"]}', now() - $4 * interval '1 minute')`,
      [`rk${i}`, `Backend Engineer ${i}`, `https://acme.example/rk${i}`, minutesAgo]);
  }
};
const state = async () => (await pool.query('SELECT state, version, scanned, run_after <= now() AS due FROM user_rank_state WHERE user_id = $1', [LOCAL_USER.id])).rows[0];
const candidates = async () => (await call('GET', '/v1/matches/candidates?limit=100')).json();
const buildNow = async () => { for (let i = 0; i < 5; i++) if ((await runRankTick(null, { inline: true })) !== 'build') break; };

beforeAll(async () => {
  await bootSelfhost(app.log);
  await app.ready();
  cookie = String((await call('POST', '/v1/selfhost/login')).headers['set-cookie']).split(';')[0];
}, 30_000);

describe('self-host: the For you list follows the crawls', () => {
  it('a list built on a tiny catalog is rebuilt when a crawl adds many jobs, and For you shows them', async () => {
    await addJobs(2, 0, 30);
    expect((await call('PUT', '/v1/profile', { target_roles: ['Backend Engineer'], skills: ['Go', 'PostgreSQL'], country: 'IN', preferred_cities: ['Hyderabad'], min_score: 0 })).statusCode).toBe(200);
    await candidates(); // ensureRank: the first build is queued
    await buildNow();
    expect(await state()).toMatchObject({ state: 'ready', version: 1, scanned: 2 });
    expect((await candidates()).candidates).toHaveLength(2);

    // A crawl run lands 30 new jobs (created a minute ago, so past the rank lag) and finishes.
    await addJobs(30, 100, 1);
    await pool.query(`INSERT INTO selfhost_crawl_runs (started_at, finished_at, boards, jobs_seen, jobs_new) VALUES (now() - interval '2 minutes', now(), 1, 30, 30)`);
    const r = await refreshRankIfStale();
    expect(r).toEqual({ changed: 30, queued: true, immediate: true }); // big change: not held back by the 10 min gap
    expect(await state()).toMatchObject({ state: 'queued', version: 1, due: true });
    const rank = (await candidates()).rank;
    expect(rank).toMatchObject({ ready: true, refreshing: true, phase: 'refreshing' }); // the web shows "Updating your ranking", not 0 matches

    await buildNow();
    expect(await state()).toMatchObject({ state: 'ready', version: 2, scanned: 32 });
    const c = await candidates();
    expect(c.rank).toMatchObject({ refreshing: false, phase: 'ready' });
    expect(c.candidates.length).toBe(32);
    expect(await refreshRankIfStale()).toMatchObject({ queued: false }); // nothing changed since: no rebuild loop
  });

  it('on a big list a small change waits for the existing min gap; enrichment of scored jobs counts as a change', async () => {
    await addJobs(1, 500, 1);
    await pool.query(`UPDATE user_rank_state SET scanned = 5000 WHERE user_id = $1`, [LOCAL_USER.id]); // 500+ jobs scanned: a rebuild is not cheap
    const r = await refreshRankIfStale();
    expect(r).toEqual({ changed: 1, queued: true, immediate: false });
    expect((await state()).due).toBe(false); // run_after = last build start + RANK_MIN_GAP_S
    await pool.query(`UPDATE user_rank_state SET state = 'ready' WHERE user_id = $1`, [LOCAL_USER.id]);
    await pool.query(`UPDATE user_rank_state SET started_at = now(), scanned = 32 WHERE user_id = $1`, [LOCAL_USER.id]);
    await pool.query(`UPDATE jobs SET structured_metadata = structured_metadata || '{"schema_version": 2, "enriched_at": "2026-11-29T00:00:00Z", "job_category": "software_engineering"}' WHERE title LIKE 'Backend Engineer 1%'`);
    const e = await refreshRankIfStale();
    expect(e.queued && e.changed).toBeGreaterThan(20);
    expect(e.immediate).toBe(true);
  });

  it('a list built on a handful of jobs is rebuilt at once for a single new job (a fresh install must not wait)', async () => {
    await pool.query(`UPDATE user_rank_state SET state = 'ready', scanned = 3, started_at = now() WHERE user_id = $1`, [LOCAL_USER.id]);
    await pool.query(`UPDATE jobs SET title = title || ' II' WHERE job_fingerprint = 'rk500'`);
    expect(await refreshRankIfStale()).toEqual({ changed: 1, queued: true, immediate: true });
  });
});
