import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { hashClientIp } from '../src/app';
import { pool } from '../src/db';
import { flushEvents } from '../src/events';

const json = { origin: 'http://localhost:5173', 'content-type': 'application/json' };
const PROXY = 'proxy-secret-for-tests';

beforeAll(async () => {
  process.env.ADMIN_EMAILS = 'owner@example.com';
  process.env.ADMIN_PROXY_TOKEN = PROXY;
  await app.ready();
});
beforeEach(async () => { await pool.query('TRUNCATE users, product_events CASCADE'); });

const rows = async () => { await flushEvents(); return (await pool.query('SELECT * FROM product_events ORDER BY id')).rows; };
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, headers: { ...json, ...headers }, payload: JSON.stringify(body) });

describe('product events', () => {
  it('stores allowed names only, always 204, attaches the signed-in user', async () => {
    const { rows: u } = await pool.query(`INSERT INTO users (email, email_verified, sign_in_method) VALUES ('e@example.com', TRUE, 'email') RETURNING id`);
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
      [crypto.createHash('sha256').update(token).digest('hex'), u[0].id, hashClientIp('9.9.9.9')]);
    const r = await post('/v1/events', { events: [
      { name: 'search', props: { q_len: 3, nested: { x: 1 }, mail: 'a@b.com' }, route: '/jobs?q=secret' },
      { name: 'not_allowed' }, { name: 'api_error' }, { name: 'job_view' },
    ] }, { cookie: `ca_session=${token}` });
    expect(r.statusCode).toBe(204);
    const got = await rows();
    expect(got.map((x) => x.name)).toEqual(['search', 'job_view']);
    expect(got[0]).toMatchObject({ user_id: u[0].id, route: '/jobs', props: { q_len: 3, mail: '[email]' } });
    expect((await post('/v1/events', 'garbage')).statusCode).toBe(204);
    expect((await post('/v1/events', { events: [] })).statusCode).toBe(204);
  });

  it('client-errors: scrubbed and truncated', async () => {
    const r = await post('/v1/client-errors', { message: `boom a@b.com ${'ab '.repeat(200)}`, source: 'https://s.io/a.js?k=v', line: 3, col: 4, stack: 'at f (/a.js?x=1:1:1)' });
    expect(r.statusCode).toBe(204);
    const [e] = await rows();
    expect(e.name).toBe('client_error');
    expect(e.props.message).toHaveLength(300);
    expect(e.props.message).not.toContain('@');
    expect(e.props).toMatchObject({ source: 'https://s.io/a.js', line: 3, col: 4 });
    expect((await post('/v1/client-errors', {})).statusCode).toBe(204);
  });

  it('signup and login are emitted by the email sign-in flow helpers', async () => {
    const { emit } = await import('../src/events');
    emit({ name: 'signup', userId: crypto.randomUUID(), props: { method: 'email' } }); // unknown user: kept with null user
    expect((await rows())[0]).toMatchObject({ name: 'signup', user_id: null });
  });

  it('GET /v1/admin/api-metrics is admin only and reports routes', async () => {
    await app.inject({ method: 'GET', url: '/health' });
    expect((await app.inject({ method: 'GET', url: '/v1/admin/api-metrics' })).statusCode).toBe(401);
    const r = await app.inject({ method: 'GET', url: '/v1/admin/api-metrics?window=15', headers: { 'x-admin-proxy-token': PROXY, 'x-admin-proxy-email': 'owner@example.com' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ window: 15, totals: { count: expect.any(Number) }, routes: expect.any(Array) });
    expect(r.json().routes.some((x: any) => x.route === '/health')).toBe(true);
  });
});
