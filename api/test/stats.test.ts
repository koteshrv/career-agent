import crypto from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../src/db';
import { redis } from '../src/redis';


const { default: app } = await import('../src/app');
const { config } = await import('../src/config');
(config as { cronToken: string }).cronToken = 'cron-test';

async function insert(o: { company: string; meta?: object; status?: string; flagged?: boolean; hidden?: string; workplace?: string }) {
  const id = crypto.randomUUID();
  const meta = { job_category: 'software_engineering', seniority: 'senior', yoe_min: 5, tech_stack: ['python', 'react'], cities: ['Pune'], ...(o.meta ?? {}), ...(o.hidden ? { hidden_reason: o.hidden } : {}) };
  await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, raw_description, structured_metadata, status, is_flagged, workplace_type, ats_provider)
     VALUES ($1, $2, $3, 'Engineer', $4, 'text', $5::jsonb, $6, $7, $8, 'lever')`,
    [id, id.replace(/-/g, '').padEnd(64, '0'), o.company, `https://x.test/${id}`, JSON.stringify(meta), o.status ?? 'active', o.flagged ?? false, o.workplace ?? 'onsite']
  );
}
const get = (url: string) => app.inject({ method: 'GET', url });

describe('stats api', () => {
  beforeAll(async () => {
    await app.ready();
    await pool.query('DELETE FROM jobs');
    // Half of Acme's postings carry an ATS tag: still one company, one slug, one count.
    for (let i = 0; i < 6; i++) await insert({ company: i % 2 ? 'Acme Corp. (acme-corp)' : 'Acme Corp.' });
    await insert({ company: 'Acme Corp.', meta: { cities: ['Mumbai'], yoe_min: 0 }, workplace: 'remote' });
    await insert({ company: 'Hidden Co', hidden: 'scam' });
    await insert({ company: 'Flagged Co', flagged: true });
    await insert({ company: 'Old Co', status: 'expired' });
  });

  it('is not ready before the first rollup', async () => {
    expect((await get('/v1/stats/overview')).statusCode).toBe(503);
  });

  it('rollup needs the cron token', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/cron/rollup-stats' })).statusCode).toBe(404);
    const ok = await app.inject({ method: 'POST', url: '/v1/cron/rollup-stats', headers: { 'x-cron-token': config.cronToken } });
    expect(ok.statusCode).toBe(200);
  });

  it('serves visible jobs only, cached', async () => {
    const r = await get('/v1/stats/overview');
    expect(r.headers['cache-control']).toBe('public, s-maxage=3600');
    const b = r.json();
    expect(b).toMatchObject({ jobs: 7, companies: 1, sources: 1 });
    expect(b.by_city).toEqual([{ key: 'Pune', count: 6 }, { key: 'Mumbai', count: 1 }]);
    expect(b.by_experience).toEqual([{ key: '5-8', count: 6 }, { key: '0-1', count: 1 }]);
    expect(b.by_work_mode).toContainEqual({ key: 'remote', count: 1 });
    expect(b.added_last_30d[0].count).toBe(7);
  });

  it('company, skill, sector pages and 404s', async () => {
    const c = (await get('/v1/stats/companies/acme-corp')).json();
    expect(c).toMatchObject({ name: 'Acme Corp.', slug: 'acme-corp', jobs: 7 });
    expect(c.top_skills[0]).toEqual({ key: 'python', count: 7 });
    expect((await get('/v1/stats/companies/hidden-co')).statusCode).toBe(404);
    expect((await get('/v1/stats/companies?limit=1')).json()).toEqual([{ slug: 'acme-corp', name: 'Acme Corp.', jobs: 7 }]);
    expect((await get('/v1/stats/skills')).json()[0]).toEqual({ skill: 'python', jobs: 7 });
    expect((await get('/v1/stats/skills/python')).json().related_skills).toEqual([{ key: 'react', count: 7 }]);
    expect((await get('/v1/stats/skills/cobol')).statusCode).toBe(404);
    expect((await get('/v1/stats/sectors/software_engineering')).json()).toMatchObject({ jobs: 7 });
  });

  it('explore: snapshot without filters, live with them, cached in Redis', async () => {
    expect((await get('/v1/stats/explore')).json().total).toBe(7);
    const r = (await get('/v1/stats/explore?city=Mumbai&city=Pune&work_mode=remote')).json();
    expect(r.total).toBe(1);
    expect(r.facets.city).toContainEqual({ key: 'Mumbai', count: 1 });
    const spy = vi.spyOn(pool, 'connect');
    expect((await get('/v1/stats/explore?work_mode=remote&city=Pune&city=Mumbai')).json().total).toBe(1);
    expect(spy).not.toHaveBeenCalled(); // normalised filter set hit the cache
  });

  it('explore degrades on timeout or overload instead of failing', async () => {
    for (const k of await redis.keys('stats:explore:*')) await redis.del(k);
    vi.spyOn(pool, 'connect').mockRejectedValueOnce(new Error('boom'));
    const r = await get('/v1/stats/explore?skill=python');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ total: null, facets: null, degraded: true });
  });

  it('status exposes no secrets', async () => {
    const b = (await get('/v1/status')).json();
    expect(b).toMatchObject({ api: 'ok', database: { up: true }, redis: { up: true } });
    expect(b.last_pull_at).toBeTruthy();
    expect(b.snapshot_updated_at).toBeTruthy();
  });
});
