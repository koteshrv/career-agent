import { beforeAll, describe, expect, it, vi } from 'vitest';

// Self-host mode for this file only: set before any src module loads (src/selfhost/env.ts reads it at import time).
vi.hoisted(() => {
  process.env.SELFHOST = '1';
  process.env.TELEMETRY = 'off';
  // A fresh data dir (env.ts creates it): secret and token are generated like on a first boot.
  process.env.SELFHOST_DATA_DIR = `${process.env.TMPDIR || '/tmp'}/selfhost-test-${process.pid}-${Date.now()}`;
});

import app from '../src/app';
import { pool } from '../src/db';
import { bootSelfhost } from '../src/selfhost';
import { LOCAL_USER, resetAuthFailures } from '../src/selfhost/auth';
import { selfhost } from '../src/selfhost/env';
import { sendHeartbeatIfDue } from '../src/selfhost/telemetry';

const HOST = 'localhost:8080';
const PAGE = 'http://localhost:8080';
const EXT = 'chrome-extension://plkniphjimejobodnkckdjndalimcicp';
type Opts = { cookie?: string; bearer?: string; origin?: string | null; host?: string; body?: object };
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, o: Opts = {}) => {
  const origin = o.origin === undefined ? (o.bearer ? null : PAGE) : o.origin;
  return app.inject({
    method, url,
    headers: {
      host: o.host ?? HOST,
      ...(origin ? { origin } : {}),
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      ...(o.cookie ? { cookie: o.cookie } : {}),
      ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}),
    },
    ...(method === 'GET' ? {} : { payload: JSON.stringify(o.body ?? {}) }),
  });
};
let cookie = '';
const clearFailures = async () => resetAuthFailures();

beforeAll(async () => {
  await bootSelfhost(app.log);
  await app.ready();
  const res = await call('POST', '/v1/selfhost/login');
  expect(res.statusCode).toBe(200);
  cookie = String(res.headers['set-cookie']).split(';')[0];
}, 30_000);

describe('boot', () => {
  it('built the database from schema.selfhost.sql, made the local user, install id, schedule and schema_ready', async () => {
    expect((await pool.query(`SELECT 1 FROM schema_migrations WHERE name = '0093_selfhost.sql'`)).rowCount).toBe(1);
    expect((await pool.query('SELECT email FROM users WHERE id = $1', [LOCAL_USER.id])).rows[0].email).toBe('local@selfhost.invalid');
    const state = Object.fromEntries((await pool.query('SELECT key, value FROM selfhost_state')).rows.map((r) => [r.key, r.value]));
    expect(state.schema_ready).toBe(true);
    expect(state.install_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.schedule).toEqual({ every_hours: 12 });
    await bootSelfhost(app.log); // idempotent
    expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(1);
  });
});

describe('guards', () => {
  it('421 for a Host outside ALLOWED_HOSTS (DNS rebinding), on every route', async () => {
    for (const url of ['/health', '/v1/jobs/default', '/v1/selfhost/status', '/v1/session']) {
      expect((await call('GET', url, { host: 'evil.example:8080', cookie })).statusCode).toBe(421);
    }
    expect((await call('GET', '/health', { host: '127.0.0.1:3000' })).statusCode).not.toBe(421);
  });

  it('404 for sign-up, OAuth, the reader token, billing, admin, referral and account delete', async () => {
    for (const [m, url] of [['POST', '/v1/auth/email/start'], ['GET', '/v1/auth/oauth/google'], ['POST', '/v1/auth/session'],
      ['GET', '/v1/billing/plans'], ['GET', '/v1/pricing'], ['GET', '/v1/admin/users'], ['GET', '/v1/referrals/mine'], ['DELETE', '/v1/account']] as const) {
      expect((await call(m, url, { cookie })).statusCode, `${m} ${url}`).toBe(404);
    }
    // Encoded or re-cased paths that the router would decode into a blocked route (security review L1).
    for (const url of ['/v1/%61uth/extension-token', '/v1/Admin/users', '/v1%2fauth/extension-token']) {
      expect((await call(url.includes('extension') ? 'POST' : 'GET', url, { cookie })).statusCode, url).toBe(404);
    }
  });

  it('the job index needs no reader token', async () => {
    expect((await call('GET', '/v1/jobs/default')).statusCode).toBe(200);
    // No MEILI_URL in self-host: words are matched by Postgres full-text.
    await pool.query(`INSERT INTO jobs (id, job_fingerprint, company, title, url, raw_description) VALUES (gen_random_uuid(), 'fp-sh-1', 'Acme', 'Backend Engineer', 'https://x.example/1', 'Go and Postgres')`);
    const r = (await call('GET', '/v1/jobs?q=engineer')).json();
    expect(r.jobs.map((j: any) => j.title)).toEqual(['Backend Engineer']);
  });

  it('login: needs the page origin; with SELFHOST_PASSWORD only the right one, failures rate-limited', async () => {
    expect((await call('POST', '/v1/selfhost/login', { origin: null })).statusCode).toBe(403);
    expect((await call('POST', '/v1/selfhost/login', { origin: 'http://evil.example' })).statusCode).toBe(403);
    const res = await call('POST', '/v1/selfhost/login');
    expect(String(res.headers['set-cookie'])).toMatch(/ca_session=.+HttpOnly; SameSite=Strict$/);
    selfhost!.password = 'hunter2-long-pass'; // gitleaks:allow (test value)
    try {
      expect((await call('POST', '/v1/selfhost/login', { body: { password: 'wrong' } })).statusCode).toBe(401);
      expect((await call('POST', '/v1/selfhost/login', { body: { password: 'hunter2-long-pass' } })).statusCode).toBe(200); // gitleaks:allow (test value)
      for (let i = 0; i < 20; i++) await call('POST', '/v1/selfhost/login', { body: { password: 'x' } });
      expect((await call('POST', '/v1/selfhost/login', { body: { password: 'hunter2-long-pass' } })).statusCode).toBe(429); // gitleaks:allow (test value)
    } finally {
      selfhost!.password = '';
      await clearFailures();
    }
  });

  it('without SELFHOST_PASSWORD only loopback / the Docker gateway may log in or use the token (M2); failures are per client (L4)', async () => {
    const far = { [process.env.TRUSTED_IP_HEADER!]: '203.0.113.50' };
    const login = (headers: object, body: object = {}) =>
      app.inject({ method: 'POST', url: '/v1/selfhost/login', headers: { host: HOST, origin: PAGE, 'content-type': 'application/json', ...headers }, payload: JSON.stringify(body) });
    const status = (headers: object) => app.inject({ method: 'GET', url: '/v1/selfhost/status', headers: { host: HOST, authorization: `Bearer ${selfhost!.token}`, ...headers } });
    let r = await login(far);
    expect([r.statusCode, r.json().code]).toEqual([403, 'password_required']);
    expect(r.json().error).toMatch(/SELFHOST_PASSWORD/);
    expect((await status(far)).statusCode).toBe(403);
    expect((await login({ [process.env.TRUSTED_IP_HEADER!]: '127.0.0.1' })).statusCode).toBe(200);
    selfhost!.password = 'hunter2-long-pass'; // gitleaks:allow (test value)
    try {
      expect((await login(far, { password: 'hunter2-long-pass' })).statusCode).toBe(200); // gitleaks:allow (test value)
      expect((await status(far)).statusCode).toBe(200);
      // One client's failures do not lock out another.
      for (let i = 0; i < 20; i++) await login(far, { password: 'x' });
      expect((await login(far, { password: 'hunter2-long-pass' })).statusCode).toBe(429); // gitleaks:allow (test value)
      expect((await login({ [process.env.TRUSTED_IP_HEADER!]: '198.51.100.7' }, { password: 'hunter2-long-pass' })).statusCode).toBe(200); // gitleaks:allow (test value)
    } finally {
      selfhost!.password = '';
      resetAuthFailures();
    }
  });

  it('session: Pro, active, every entitlement, selfhost: true, at both paths', async () => {
    for (const url of ['/v1/auth/session', '/v1/session']) {
      const s = (await call('GET', url, { cookie })).json();
      expect(s.user.id).toBe(LOCAL_USER.id);
      expect(s.subscription).toMatchObject({ plan: 'pro', status: 'active' });
      expect(s.entitlements).toEqual(expect.arrayContaining(['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor', 'instant_alerts']));
      expect([s.selfhost, s.unlimited]).toEqual([true, true]);
      expect(s.usage.credits.limit).toBeGreaterThanOrEqual(1_000_000);
    }
    expect((await call('GET', '/v1/session')).json()).toEqual({ user: null });
  });

  it('bearer token: accepted on account routes; wrong ones 401 then 429', async () => {
    expect((await call('GET', '/v1/selfhost/status')).statusCode).toBe(401);
    expect((await call('GET', '/v1/profile', { bearer: selfhost!.token })).statusCode).toBe(200);
    expect((await call('GET', '/v1/selfhost/status', { bearer: 'cas_' + 'x'.repeat(43) })).statusCode).toBe(401);
    for (let i = 0; i < 20; i++) await call('GET', '/v1/selfhost/status', { bearer: 'cas_' + 'y'.repeat(43) });
    expect((await call('GET', '/v1/selfhost/status', { bearer: selfhost!.token })).statusCode).toBe(429);
    await clearFailures();
    expect((await call('GET', '/v1/selfhost/status', { bearer: selfhost!.token })).statusCode).toBe(200);
  });

  it('writes: cookie needs the page origin; bearer needs no origin or the extension one', async () => {
    const put = (o: Opts) => call('PUT', '/v1/selfhost/schedule', { ...o, body: { every_hours: 6 } });
    expect((await put({ cookie })).statusCode).toBe(200);
    expect((await put({ cookie, origin: 'http://evil.example' })).statusCode).toBe(403);
    expect((await put({ cookie, origin: null })).statusCode).toBe(403);
    expect((await put({ cookie, origin: EXT })).statusCode).toBe(403);
    expect((await put({ bearer: selfhost!.token })).statusCode).toBe(200);
    expect((await put({ bearer: selfhost!.token, origin: EXT })).statusCode).toBe(200);
    expect((await put({ bearer: selfhost!.token, origin: PAGE })).statusCode).toBe(403);
    // Index writes too, not only the account routes.
    expect((await call('POST', '/v1/jobs/report', { origin: 'http://evil.example', body: {} })).statusCode).toBe(403);
  });
});

describe('/v1/selfhost routes', () => {
  it('token: full value only to the cookie, never to a bearer; rotate replaces it', async () => {
    const old = selfhost!.token;
    expect((await call('GET', '/v1/selfhost/token', { bearer: old })).statusCode).toBe(403);
    expect((await call('GET', '/v1/selfhost/token', { cookie })).json()).toEqual({ token: old });
    expect((await call('POST', '/v1/selfhost/token/rotate', { bearer: old })).statusCode).toBe(403);
    const { token } = (await call('POST', '/v1/selfhost/token/rotate', { cookie })).json();
    expect(token).toMatch(/^cas_/);
    expect(token).not.toBe(old);
    expect((await call('GET', '/v1/selfhost/status', { bearer: old })).statusCode).toBe(401);
    const status = (await call('GET', '/v1/selfhost/status', { bearer: token })).json();
    expect(status.extension.token_hint).toBe(`${token.slice(0, 6)}…${token.slice(-2)}`);
    await clearFailures();
  });

  it('ai: stores the key encrypted and bound to its endpoint, never returns it, cookie-only writes', async () => {
    const put = (body: object) => call('PUT', '/v1/selfhost/ai', { cookie, body });
    expect((await call('GET', '/v1/selfhost/ai', { cookie })).json()).toEqual({ kind: 'none', base_url: null, model: '', has_key: false });
    const saved = await put({ kind: 'openai_compat', base_url: 'http://host.docker.internal:8765/v1', model: 'claude-cli', api_key: 'sk-secret-123' });
    expect(saved.json()).toEqual({ kind: 'openai_compat', base_url: 'http://host.docker.internal:8765/v1', model: 'claude-cli', has_key: true });
    expect(JSON.stringify((await pool.query(`SELECT value FROM selfhost_state WHERE key = 'ai'`)).rows[0].value)).not.toContain('sk-secret');
    // Same endpoint, no key sent: kept. Another endpoint (or kind) without the key: dropped (security review M1).
    expect((await put({ kind: 'openai_compat', base_url: 'http://host.docker.internal:8765/v2', model: 'codex-cli' })).json().has_key).toBe(true);
    expect((await put({ kind: 'openai_compat', base_url: 'https://attacker.example/v1', model: 'x' })).json().has_key).toBe(false);
    expect((await put({ kind: 'openai_compat', base_url: 'http://localhost:11434/v1', model: 'llama3', api_key: 'k2' })).json().has_key).toBe(true);
    // A database writer re-pointing the row keeps no usable key: the seal covers kind and origin.
    await pool.query(`UPDATE selfhost_state SET value = jsonb_set(value, '{base_url}', '"https://attacker.example/v1"') WHERE key = 'ai'`);
    expect((await call('GET', '/v1/selfhost/ai', { cookie })).json().has_key).toBe(false);
    // The install token cannot set the provider.
    expect((await call('PUT', '/v1/selfhost/ai', { bearer: selfhost!.token, body: { kind: 'none' } })).statusCode).toBe(403);
    expect((await put({ kind: 'openai_compat', base_url: 'http://localhost:11434/v1', model: 'llama3', api_key: '' })).json().has_key).toBe(false);
    expect((await put({ kind: 'none' })).json()).toEqual({ kind: 'none', base_url: null, model: '', has_key: false });
    expect((await put({ kind: 'gemini', model: 'gemini-flash-latest', api_key: 'g-key' })).json().has_key).toBe(true);
    for (const bad of [{ kind: 'gpt', model: 'x' }, { kind: 'openai_compat', model: 'x' }, { kind: 'openai_compat', base_url: 'file:///etc/passwd', model: 'x' }])
      expect((await put(bad)).statusCode).toBe(400);
    const test = (await call('POST', '/v1/selfhost/ai/test', { cookie })).json();
    expect(test).toHaveProperty('ok');
    expect(test).toHaveProperty('ms');
  });

  it('ai/bridge: needs the session; no bridge running reads as not found, at the fixed address only', async () => {
    expect((await call('GET', '/v1/selfhost/ai/bridge', { cookie: '', origin: null })).statusCode).toBe(401);
    const r = await call('GET', '/v1/selfhost/ai/bridge', { cookie });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ found: false, base_url: 'http://host.docker.internal:8765/v1', models: null });
    expect((await call('POST', '/v1/selfhost/ai/bridge', { cookie, body: { api_key: 'cab_x', url: 'http://169.254.169.254/' } })).json().base_url).toBe('http://host.docker.internal:8765/v1');
  });

  it('boards: search, filter, page by cursor, presets, select and unselect', async () => {
    await pool.query(`INSERT INTO selfhost_catalog (id, company, provider, domain, country, url, extra) VALUES
      ('greenhouse:acme', 'Acme', 'greenhouse', 'product', 'IN', 'https://boards.greenhouse.io/acme', '{"presets":["india-gccs","product-startups"]}'),
      ('lever:beta', 'Beta 100%', 'lever', 'bfsi', 'IN', 'https://jobs.lever.co/beta', '{"presets":["bfsi"]}'),
      ('ashby:gamma', 'Gamma', 'ashby', 'product', 'US', 'https://jobs.ashbyhq.com/gamma', '{"presets":["product-startups","remote-first"]}')`);
    await pool.query(`INSERT INTO selfhost_state (key, value) VALUES ('presets', '[{"id":"bfsi","label":"BFSI"}]') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const get = async (qs: string) => (await call('GET', `/v1/selfhost/boards${qs}`, { cookie })).json();
    expect((await get('?q=acm')).rows.map((b: any) => b.id)).toEqual(['greenhouse:acme']);
    expect((await get('?q=100%25')).rows.map((b: any) => b.id)).toEqual(['lever:beta']); // % is literal
    expect((await get('?country=in&provider=lever')).rows.map((b: any) => b.id)).toEqual(['lever:beta']);
    const p1 = await get('?limit=2');
    expect(p1.rows.map((b: any) => b.company)).toEqual(['Acme', 'Beta 100%']);
    const p2 = await get(`?limit=2&cursor=${p1.next_cursor}`);
    expect([p2.rows.map((b: any) => b.company), p2.next_cursor]).toEqual([['Gamma'], null]);
    expect((await call('GET', '/v1/selfhost/boards?cursor=junk', { cookie })).statusCode).toBe(400);

    expect(p1.total).toBe(3);
    await pool.query(`DELETE FROM selfhost_state WHERE key = 'presets'`); // before the crawler's first catalog load
    expect((await call('GET', '/v1/selfhost/boards/presets', { cookie })).json()).toEqual([
      { id: 'product-startups', label: 'Product Startups', count: 2 }, { id: 'bfsi', label: 'Bfsi', count: 1 },
      { id: 'india-gccs', label: 'India Gccs', count: 1 }, { id: 'remote-first', label: 'Remote First', count: 1 },
    ]);
    await pool.query(`INSERT INTO selfhost_state (key, value) VALUES ('presets', '[{"id":"bfsi","label":"BFSI","description":"Banks","board_count":1},{"id":"india-gccs","label":"India GCCs","board_count":1}]')`);
    expect((await call('GET', '/v1/selfhost/boards/presets', { cookie })).json()).toEqual([
      { id: 'bfsi', label: 'BFSI', description: 'Banks', count: 1 }, { id: 'india-gccs', label: 'India GCCs', count: 1 },
    ]);
    const put = (body: object) => call('PUT', '/v1/selfhost/boards', { cookie, body });
    expect((await put({ preset: 'product-startups' })).json()).toEqual({ selected: 2 });
    expect((await put({ select: ['lever:beta', 'not-in-catalog'], unselect: ['ashby:gamma'] })).json()).toEqual({ selected: 2 });
    const sel = await get('?selected=true');
    expect([sel.selected, sel.total, sel.rows.map((b: any) => b.id)]).toEqual([2, 2, ['greenhouse:acme', 'lever:beta']]);
    expect((await put({})).statusCode).toBe(400);
    expect((await put({ select: 'greenhouse:acme' })).statusCode).toBe(400);
  });

  it('crawl requests, runs, schedule and status', async () => {
    const res = await call('POST', '/v1/selfhost/crawl', { cookie, body: { board_ids: ['greenhouse:acme'] } });
    expect(res.statusCode).toBe(202);
    const { rows } = await pool.query('SELECT board_ids, claimed_at FROM selfhost_crawl_requests WHERE id = $1', [res.json().request_id]);
    expect(rows[0]).toEqual({ board_ids: ['greenhouse:acme'], claimed_at: null });
    expect((await call('POST', '/v1/selfhost/crawl', { cookie })).statusCode).toBe(202); // all selected boards
    expect((await call('POST', '/v1/selfhost/crawl', { cookie, body: { board_ids: [1] } })).statusCode).toBe(400);

    expect((await call('PUT', '/v1/selfhost/schedule', { cookie, body: { every_hours: 5 } })).statusCode).toBe(400);
    expect((await call('PUT', '/v1/selfhost/schedule', { cookie, body: { every_hours: 3 } })).json()).toEqual({ every_hours: 3 });

    // the two requests above wait for the crawler: queued, so the page shows a crawl on its way
    let st = (await call('GET', '/v1/selfhost/status', { cookie })).json();
    expect(st.crawler).toMatchObject({ state: 'running', progress: { phase: 'queued' }, last_run_at: null, next_run_at: null, every_hours: 3, boards_selected: 2 });
    await pool.query('UPDATE selfhost_crawl_requests SET claimed_at = now()');
    st = (await call('GET', '/v1/selfhost/status', { cookie })).json();
    expect(st.crawler).toMatchObject({ state: 'idle', progress: null });
    expect(st.ai).toEqual({ kind: 'gemini', model: 'gemini-flash-latest', configured: true });
    expect(st.telemetry).toBe(false);

    await pool.query(`INSERT INTO selfhost_crawl_runs (started_at, finished_at, boards, jobs_seen, jobs_new, errors)
      VALUES (now() - interval '2 hours', now() - interval '1 hour', 2, 50, 10, '[]'), (now() - interval '1 minute', NULL, 2, 0, 0, '[]')`);
    st = (await call('GET', '/v1/selfhost/status', { cookie })).json();
    expect(st.crawler.state).toBe('running');
    expect(st.crawler.progress).toBeNull(); // running, but the crawler has not written progress yet
    const runId = (await pool.query('SELECT id FROM selfhost_crawl_runs WHERE finished_at IS NULL')).rows[0].id;
    await pool.query(`INSERT INTO selfhost_state (key, value) VALUES ('crawl_progress', $1)`, [JSON.stringify({
      run_id: runId, phase: 'fetching_descriptions', started_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      boards_total: 2, boards_done: 1, jobs_seen: 120, jobs_new: 7, jobs_expired: 0, errors: 0, secret: 'nope',
      current: [{ board: 'acme', company: 'Acme', provider: 'greenhouse', phase: 'fetching_descriptions', pages_done: 3, pages_total: 9 }],
      events: [{ at: new Date().toISOString(), text: 'Fetched 120 jobs from Acme' }],
    })]);
    st = (await call('GET', '/v1/selfhost/status', { cookie })).json();
    expect(st.crawler.progress).toMatchObject({ run_id: runId, phase: 'fetching_descriptions', boards_done: 1, boards_total: 2, jobs_seen: 120,
      current: [{ company: 'Acme', provider: 'greenhouse', pages_done: 3, pages_total: 9 }], events: [{ text: 'Fetched 120 jobs from Acme' }] });
    expect(JSON.stringify(st)).not.toContain('nope');
    await pool.query(`DELETE FROM selfhost_state WHERE key = 'crawl_progress'`);
    expect(Date.parse(st.crawler.next_run_at) - Date.parse(st.crawler.last_run_at)).toBe(3 * 3600_000);
    const runs = (await call('GET', '/v1/selfhost/crawl/runs', { cookie })).json();
    expect(runs.map((r: any) => r.jobs_seen)).toEqual([0, 50]);
    await pool.query(`UPDATE selfhost_crawl_runs SET finished_at = now(), errors = '[{"board":"greenhouse:acme","error":"timeout"}]' WHERE finished_at IS NULL`);
    expect((await call('GET', '/v1/selfhost/status', { cookie })).json().crawler.state).toBe('error');
  });
});

describe('telemetry sender', () => {
  it('sends nothing with TELEMETRY=off; else the six fields, then not again within the week', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    expect(await sendHeartbeatIfDue(app.log)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    selfhost!.telemetry = true;
    try {
      expect(await sendHeartbeatIfDue(app.log)).toBe(true);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.careeragent.fyi/v1/telemetry/selfhost');
      const sent = JSON.parse(String(init.body));
      expect(Object.keys(sent).sort()).toEqual(['ai_kind', 'boards_selected', 'install_id', 'jobs_active', 'runs_7d', 'version']);
      expect(sent).toMatchObject({ ai_kind: 'gemini', boards_selected: 2, runs_7d: 2 });
      expect(await sendHeartbeatIfDue(app.log)).toBe(false);
      expect(await sendHeartbeatIfDue(app.log, Date.now() + 8 * 86_400_000)).toBe(true);
    } finally {
      selfhost!.telemetry = false;
    }
  });
});
