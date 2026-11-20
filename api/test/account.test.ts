import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import app from '../src/app';
import { pool } from '../src/db';

const ORIGIN = 'http://localhost:5173';
const ADMIN = 'owner-acct@example.com';

async function signIn(email = `a${crypto.randomBytes(6).toString('hex')}@example.com`) {
  const { rows } = await pool.query('INSERT INTO users (email) VALUES ($1) RETURNING id', [email]);
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [
    crypto.createHash('sha256').update(token).digest('hex'), rows[0].id,
  ]);
  return { id: rows[0].id as string, email, cookie: `ca_session=${token}` };
}
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, cookie: string | null, payload?: object, origin: string | null = ORIGIN) =>
  app.inject({
    method, url,
    headers: { ...(origin ? { origin } : {}), ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(payload ? { payload: JSON.stringify(payload) } : {}),
  });
const del = (u: { cookie: string; email: string }, confirm: unknown = u.email) => call('DELETE', '/v1/account', u.cookie, { confirm });

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  await app.ready();
});

describe('DELETE /v1/account', () => {
  it('needs a session, an allowed origin and the right confirmation', async () => {
    expect((await call('DELETE', '/v1/account', null, { confirm: 'x@y.z' })).statusCode).toBe(401);
    const u = await signIn();
    expect((await call('DELETE', '/v1/account', u.cookie, { confirm: u.email }, 'https://evil.example')).statusCode).toBe(403);
    expect((await call('DELETE', '/v1/account', u.cookie, { confirm: u.email }, null)).statusCode).toBe(403);
    expect((await del(u, 'someone-else@example.com')).statusCode).toBe(400);
    expect((await call('DELETE', '/v1/account', u.cookie, {})).statusCode).toBe(400);
    expect((await del(u, 42)).statusCode).toBe(400);
    const { rows } = await pool.query('SELECT deleted_at FROM users WHERE id = $1', [u.id]);
    expect(rows[0].deleted_at).toBeNull();
  });

  it('deletes only the caller (confirm is case- and space-insensitive), clears the cookie, then 401', async () => {
    const a = await signIn();
    const b = await signIn();
    await pool.query("INSERT INTO saved_searches (user_id, name, params) VALUES ($1, 'x', '{}')", [b.id]);
    const res = await call('DELETE', '/v1/account', a.cookie, { confirm: `  ${a.email.toUpperCase()} `, id: b.id, userId: b.id });
    expect(res.statusCode).toBe(204);
    expect(String(res.headers['set-cookie'])).toMatch(/ca_session=;|Max-Age=0/i);
    expect((await pool.query('SELECT deleted_at FROM users WHERE id = $1', [a.id])).rows[0].deleted_at).not.toBeNull();
    expect((await pool.query('SELECT deleted_at FROM users WHERE id = $1', [b.id])).rows[0].deleted_at).toBeNull();
    expect((await pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [b.id])).rowCount).toBe(1);
    expect((await pool.query('SELECT 1 FROM saved_searches WHERE user_id = $1', [b.id])).rowCount).toBe(1);
    expect((await pool.query("SELECT 1 FROM admin_audit WHERE action = 'self_delete_account' AND target = $1", [a.id])).rowCount).toBe(1);
    expect((await call('DELETE', '/v1/account', a.cookie, { confirm: a.email })).statusCode).toBe(401);
    expect((await call('GET', '/v1/account/export', a.cookie)).statusCode).toBe(401);
    expect((await call('GET', '/v1/account/export', b.cookie)).statusCode).toBe(200);
  });

  it("user A cannot delete B by sending B's email", async () => {
    const a = await signIn();
    const b = await signIn();
    expect((await call('DELETE', '/v1/account', a.cookie, { confirm: b.email })).statusCode).toBe(400);
    expect((await pool.query('SELECT deleted_at FROM users WHERE id = $1', [b.id])).rows[0].deleted_at).toBeNull();
  });

  it('refuses an admin account', async () => {
    const admin = await signIn(ADMIN);
    expect((await del(admin)).statusCode).toBe(403);
    expect((await pool.query('SELECT deleted_at FROM users WHERE id = $1', [admin.id])).rows[0].deleted_at).toBeNull();
  });

  it('is rate limited', async () => {
    const u = await signIn();
    for (let i = 0; i < 5; i++) expect((await del(u, 'nope@example.com')).statusCode).toBe(400);
    expect((await del(u)).statusCode).toBe(429);
  });
});

describe('GET /v1/account/export', () => {
  it('is the caller\'s data only, as a no-store download, without secrets', async () => {
    expect((await call('GET', '/v1/account/export', null)).statusCode).toBe(401);
    const a = await signIn();
    const b = await signIn();
    await call('PUT', '/v1/pipeline/p1', a.cookie, { item: { status: 'SAVED', company: 'AcmeA', url: 'https://x.example/a' } });
    await call('PUT', '/v1/pipeline/p2', b.cookie, { item: { status: 'SAVED', company: 'SecretB' } });
    await call('PUT', '/v1/answers', a.cookie, { question: 'Why us?', answer: 'Because A' });
    await pool.query("INSERT INTO saved_searches (user_id, name, params) VALUES ($1, 'sa', '{}'), ($2, 'sb', '{}')", [a.id, b.id]);
    const res = await call('GET', '/v1/account/export', a.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="careeragent-export-\d{4}-\d{2}-\d{2}\.json"$/);
    const j = res.json();
    expect(j.account.email).toBe(a.email);
    expect(j.pipeline.map((i: any) => i.company)).toEqual(['AcmeA']);
    expect(j.answers[0].answer).toBe('Because A');
    expect(j.savedSearches.map((s: any) => s.name)).toEqual(['sa']);
    expect(res.body).not.toContain('SecretB');
    expect(res.body).not.toContain(b.email);
    expect(res.body).not.toMatch(/token_hash|storage_key|session|password|ext_epoch/i);
    // Round trip: the import route accepts it.
    const c = await signIn();
    const imp = await call('POST', '/v1/account/import', c.cookie, j);
    expect(imp.statusCode).toBe(200);
    expect(imp.json().pipeline).toBe(1);
  });
});

describe('pipeline url validation', () => {
  it.each(['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'ftp://x', '//x.example'])(
    'rejects %s', async (url) => {
      const u = await signIn();
      expect((await call('PUT', '/v1/pipeline/p1', u.cookie, { item: { status: 'SAVED', url } })).statusCode).toBe(400);
    });

  it('accepts http(s), trims, and the import drops a bad link but keeps the entry', async () => {
    const u = await signIn();
    const ok = await call('PUT', '/v1/pipeline/p1', u.cookie, { item: { status: 'SAVED', url: '  HTTPS://x.example/j ' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().item.url).toBe('HTTPS://x.example/j');
    const imp = await call('POST', '/v1/account/import', u.cookie, { pipeline: [
      { id: 'i1', status: 'SAVED', company: 'C', url: 'javascript:alert(1)' }, { id: 'i2', status: 'SAVED', url: 'http://ok.example' },
    ] });
    expect(imp.json().pipeline).toBe(2);
    const items = (await call('GET', '/v1/pipeline', u.cookie)).json().items;
    expect(items.find((i: any) => i.id === 'i1').url).toBeUndefined();
    expect(items.find((i: any) => i.id === 'i2').url).toBe('http://ok.example');
  });
});
