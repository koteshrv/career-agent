import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { hashClientIp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { aiState, barOf, feedState, urState, recordChecks, resetStatusCache } from '../src/saas/status';

(config as { cronToken: string }).cronToken = 'cron-test';
const ORIGIN = 'http://localhost:5173';
const json = { origin: ORIGIN, 'content-type': 'application/json' };
const ADMIN = 'owner@example.com';

let n = 0;
async function user(email = `u${++n}-${Date.now()}@example.com`) {
  const { rows } = await pool.query(`INSERT INTO users (email, email_verified, sign_in_method) VALUES ($1, TRUE, 'email') RETURNING id`, [email]);
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(`INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
    [crypto.createHash('sha256').update(token).digest('hex'), rows[0].id, hashClientIp(`8.9.${++n}.7`)]);
  return { id: rows[0].id as string, cookie: `ca_session=${token}` };
}
const call = (cookie: string | null, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, extra: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { ...json, ...(cookie ? { cookie } : {}), ...extra }, payload: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  process.env.ADMIN_PROXY_TOKEN = 'proxy-secret-for-tests';
  await app.ready();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, status_checks, incidents, admin_audit CASCADE');
  resetStatusCache();
});

describe('status computation', () => {
  it('maps feed age, AI health and hourly buckets', () => {
    expect([urState(2), urState(8), urState(9), urState(0)]).toEqual(['operational', 'degraded', 'outage', 'outage']);
    expect(feedState(2)).toBe('operational');
    expect(feedState(40)).toBe('degraded');
    expect(feedState(200)).toBe('outage');
    expect(feedState(null)).toBe('outage');
    expect(aiState(0, 0, 0)).toBe('outage');
    expect(aiState(1, 2, 2)).toBe('operational'); // too few samples to judge
    expect(aiState(1, 10, 3)).toBe('degraded');
    expect(aiState(1, 10, 8)).toBe('outage');
    expect(barOf(0, 0)).toBe('none');
    expect(barOf(4, 0)).toBe('operational');
    expect(barOf(4, 1)).toBe('degraded');
    expect(barOf(4, 2)).toBe('outage');
  });

  it('prunes checks older than 30 days when recording', async () => {
    await pool.query(`INSERT INTO status_checks (component, at, ok) VALUES ('api', now() - interval '31 days', true), ('api', now() - interval '2 days', true)`);
    await recordChecks([{ id: 'api', name: 'API', state: 'operational', ms: 3 }]);
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM status_checks');
    expect(rows[0].n).toBe(2);
  });
});

describe('GET /v1/status', () => {
  it('is public, cached, shaped, and leaks nothing', async () => {
    await pool.query(`INSERT INTO status_checks (component, at, ok, latency_ms) VALUES ('api', now(), true, 5), ('api', now(), false, 9)`);
    await pool.query(`INSERT INTO incidents (title, body, severity, component) VALUES ('Slow search', 'We are looking.', 'minor', 'search')`);
    const res = await call(null, 'GET', '/v1/status/public');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=30');
    const b = res.json();
    expect(Object.keys(b).sort()).toEqual(['components', 'incidents', 'state', 'updated_at']);
    expect(['operational', 'degraded', 'outage']).toContain(b.state);
    expect(b.state).not.toBe('operational'); // an open minor incident
    const api = b.components.find((c: any) => c.id === 'api');
    expect(Object.keys(api).sort()).toEqual(['bars', 'id', 'name', 'state', 'uptime_24h']);
    expect(api.bars).toHaveLength(24);
    expect(api.bars[23]).toBe('outage');
    expect(api.uptime_24h).toBe(50);
    expect(b.components.map((c: any) => c.id)).toEqual(expect.arrayContaining(['api']));
    expect(b.incidents[0]).toMatchObject({ title: 'Slow search', severity: 'minor', component: 'search', resolved_at: null });
    const text = JSON.stringify(b);
    expect(text).not.toMatch(/localhost|127\.0\.0\.1|postgres|redis|latency|version|commit|ECONN/i);
    expect(text).not.toContain('latency_ms');
  });

  it('serves a cached body for 30 s', async () => {
    const a = (await call(null, 'GET', '/v1/status/public')).json();
    await pool.query(`INSERT INTO incidents (title) VALUES ('later')`);
    expect((await call(null, 'GET', '/v1/status/public')).json().updated_at).toBe(a.updated_at);
  });
});

describe('cron and admin routes', () => {
  it('cron needs the token, then records one row per component', async () => {
    expect((await call(null, 'POST', '/v1/cron/status-check')).statusCode).toBe(404);
    const ok = await call(null, 'POST', '/v1/cron/status-check', undefined, { 'x-cron-token': 'cron-test' });
    expect(ok.statusCode).toBe(200);
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM status_checks');
    expect(rows[0].n).toBe(ok.json().recorded);
  });

  it('guards incident routes and audits the owner creating and resolving', async () => {
    const plain = await user();
    const px = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': ADMIN };
    for (const [m, url] of [['POST', '/v1/admin/incidents'], ['POST', '/v1/admin/incidents/1/resolve']] as const) {
      expect((await call(null, m, url, { title: 'x' })).statusCode, 'signed out').toBe(401);
      expect((await call(plain.cookie, m, url, { title: 'x' })).statusCode, 'non-admin').toBe(401);
    }
    const created = await call(null, 'POST', '/v1/admin/incidents', { title: 'Feed delayed', body: 'Pull is late.', severity: 'major', component: 'feed' }, px);
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    expect((await call(null, 'POST', '/v1/admin/incidents', { title: 'x', severity: 'bogus' }, px)).statusCode).toBe(400);
    expect((await call(null, 'POST', `/v1/admin/incidents/${id}/resolve`, undefined, px)).statusCode).toBe(200);
    expect((await call(null, 'POST', `/v1/admin/incidents/${id}/resolve`, undefined, px)).statusCode).toBe(404);
    const { rows } = await pool.query('SELECT action FROM admin_audit ORDER BY id');
    expect(rows.map((r) => r.action)).toEqual(['create_incident', 'resolve_incident']);
    const pub = (await call(null, 'GET', '/v1/status/public')).json();
    expect(pub.incidents[0].resolved_at).not.toBeNull();
  });
});

describe('pipeline source and extension counter', () => {
  const item = (status: string, extra = {}) => ({ item: { status, company: 'Acme', title: 'Dev', ...extra } });
  it('records the source from the bearer, keeps the first source, and counts by source and month', async () => {
    const u = await user();
    const minted = await call(u.cookie, 'POST', '/v1/auth/extension-token');
    const bearer = { authorization: `Bearer ${minted.json().token}`, origin: 'chrome-extension://abc' };
    expect((await call(null, 'PUT', '/v1/pipeline/e1', item('APPLIED'), bearer)).statusCode).toBe(200);
    expect((await call(null, 'PUT', '/v1/pipeline/e2', item('APPLIED', { appliedDate: '2020-01-05T00:00:00Z' }), bearer)).statusCode).toBe(200);
    expect((await call(null, 'PUT', '/v1/pipeline/e3', item('SAVED'), bearer)).statusCode).toBe(200);
    expect((await call(u.cookie, 'PUT', '/v1/pipeline/w1', item('APPLIED'))).statusCode).toBe(200);
    // The web editing an extension-created entry does not take it over.
    expect((await call(u.cookie, 'PUT', '/v1/pipeline/e1', item('INTERVIEWING'))).statusCode).toBe(200);
    const { rows } = await pool.query('SELECT id, source FROM user_pipeline WHERE user_id = $1 ORDER BY id', [u.id]);
    expect(rows).toEqual([{ id: 'e1', source: 'extension' }, { id: 'e2', source: 'extension' }, { id: 'e3', source: 'extension' }, { id: 'w1', source: 'web' }]);
    const list = await call(u.cookie, 'GET', '/v1/pipeline/extension-stats');
    expect(list.json()).toEqual({ month: 1, total: 2 });
  });

  it('marks an import as such', async () => {
    const u = await user();
    await call(u.cookie, 'POST', '/v1/account/import', { pipeline: [{ id: 'i1', status: 'APPLIED' }] });
    const { rows } = await pool.query('SELECT source FROM user_pipeline WHERE user_id = $1', [u.id]);
    expect(rows[0].source).toBe('import');
  });
});
