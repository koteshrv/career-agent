import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { hashClientIp } from '../src/app';
import { pool } from '../src/db';
import { cleanPath, cleanReport } from '../src/saas/autofillReports';

const ADMIN = 'owner@example.com';
const json = { origin: 'http://localhost:5173', 'content-type': 'application/json' };
let n = 0;
async function user(email = `u${++n}-${Date.now()}@example.com`) {
  const { rows } = await pool.query(`INSERT INTO users (email, email_verified, sign_in_method) VALUES ($1, TRUE, 'email') RETURNING id`, [email]);
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(`INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
    [crypto.createHash('sha256').update(token).digest('hex'), rows[0].id, hashClientIp(`8.9.${++n}.7`)]);
  return { id: rows[0].id as string, cookie: `ca_session=${token}` };
}
const call = (cookie: string | null, method: 'GET' | 'POST', url: string, body?: unknown, extra: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { ...json, ...(cookie ? { cookie } : {}), ...extra }, payload: body === undefined ? undefined : JSON.stringify(body) });
const report = (over: Record<string, unknown> = {}) => ({
  ats: 'greenhouse', host: 'job-boards.greenhouse.io', path: '/seatgeek/jobs/4012345?gh_src=x#app', label: 'Are you authorized to work in the United States?',
  canonical: 'workAuthorization', reason: 'no_profile_value',
  field: { type: 'text', tag: 'input', role: 'combobox', autocomplete: '', name: '', id: 'question_1', required: true, options: ['Yes', 'No'], value: 'secret@x.com' },
  ...over,
});

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  process.env.ADMIN_PROXY_TOKEN = 'proxy-secret-for-tests';
  await app.ready();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, autofill_reports, admin_audit CASCADE');
});

describe('cleaning', () => {
  it('drops query, fragment and id-like segments from the path', () => {
    expect(cleanPath('/seatgeek/jobs/4012345?gh_src=x#app')).toBe('/seatgeek/jobs/:id');
    expect(cleanPath('/acme/3f2b8c1e-1111-2222-3333-444455556666/apply')).toBe('/acme/:id/apply');
    expect(cleanPath('')).toBe('/');
  });
  it('rejects a label with an email or a long number and never keeps unknown field keys', () => {
    expect(cleanReport(report({ label: 'Email jane@x.com' }), '1')).toBeNull();
    expect(cleanReport(report({ label: 'Phone 9845012345' }), '1')).toBeNull();
    expect(cleanReport(report({ reason: 'whatever' }), '1')).toBeNull();
    expect(cleanReport(report({ host: 'evil.com/x?y' }), '1')).toBeNull();
    expect(cleanReport(report(), '1.2.0')!.field).not.toHaveProperty('value');
  });
});

describe('POST /v1/extension/field-reports', () => {
  it('needs the extension token', async () => {
    expect((await call(null, 'POST', '/v1/extension/field-reports', { reports: [report()] })).statusCode).toBe(401);
  });

  it('stores structure only, dedupes by host+label+canonical+reason with a counter, and caps the batch', async () => {
    const u = await user();
    const minted = await call(u.cookie, 'POST', '/v1/auth/extension-token');
    const bearer = { authorization: `Bearer ${minted.json().token}`, origin: 'chrome-extension://abc' };
    const post = (reports: unknown[]) => call(null, 'POST', '/v1/extension/field-reports', { reports, version: '1.2.0' }, bearer);
    const first = await post([report(), report(), report({ label: 'Bad jane@x.com' })]);
    expect(first.json()).toEqual({ accepted: 1, dropped: 2 });
    expect((await post([report()])).statusCode).toBe(200);
    const { rows } = await pool.query('SELECT * FROM autofill_reports');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ats: 'greenhouse', path: '/seatgeek/jobs/:id', count: 2, ext_version: '1.2.0', canonical: 'workAuthorization' });
    expect(rows[0].field).toEqual({ type: 'text', tag: 'input', role: 'combobox', autocomplete: '', name: '', id: 'question_1', required: true, options: ['Yes', 'No'] });
    expect(JSON.stringify(rows)).not.toContain('secret@x.com');
    expect((await post(Array.from({ length: 51 }, () => report()))).statusCode).toBe(400);
  });

  it('rate limits a user', async () => {
    const u = await user();
    const minted = await call(u.cookie, 'POST', '/v1/auth/extension-token');
    const bearer = { authorization: `Bearer ${minted.json().token}`, origin: 'chrome-extension://abc' };
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await call(null, 'POST', '/v1/extension/field-reports', { reports: [report({ label: `Q${i}` })] }, bearer)).statusCode;
    expect(last).toBe(429);
  });
});

describe('GET /v1/admin/autofill-reports', () => {
  it('is proxy-only (cookies, even the owner\'s, get 401), groups by host+label, filters, and exports CSV', async () => {
    const owner = await user(ADMIN);
    const PX = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': ADMIN };
    const plain = await user();
    const mint = async (u: { cookie: string }) => ({ authorization: `Bearer ${(await call(u.cookie, 'POST', '/v1/auth/extension-token')).json().token}`, origin: 'chrome-extension://abc' });
    const b = await mint(plain);
    await call(null, 'POST', '/v1/extension/field-reports', { reports: [report(), report({ reason: 'widget_unsupported' }), report({ ats: 'lever', host: 'jobs.lever.co', label: 'Resume/CV', canonical: 'resume', reason: 'upload_blocked', field: { type: 'file', tag: 'input' } })] }, b);
    expect((await call(plain.cookie, 'GET', '/v1/admin/autofill-reports')).statusCode).toBe(401);
    expect((await call(owner.cookie, 'GET', '/v1/admin/autofill-reports')).statusCode).toBe(401);
    const all = (await call(null, 'GET', '/v1/admin/autofill-reports', undefined, PX)).json().reports;
    expect(all).toHaveLength(2);
    const gh = all.find((r: any) => r.host === 'job-boards.greenhouse.io');
    expect(gh).toMatchObject({ count: 2, reasons: ['no_profile_value', 'widget_unsupported'], canonicals: ['workAuthorization'] });
    const lever = (await call(null, 'GET', '/v1/admin/autofill-reports?ats=lever&reason=upload_blocked', undefined, PX)).json().reports;
    expect(lever.map((r: any) => r.label)).toEqual(['Resume/CV']);
    expect((await call(null, 'GET', '/v1/admin/autofill-reports?reason=nope', undefined, PX)).statusCode).toBe(400);
    const csv = await call(null, 'GET', '/v1/admin/autofill-reports?format=csv', undefined, PX);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\n')[0]).toContain('host,label,ats,count,reasons');
    expect(csv.body).toContain('Are you authorized to work in the United States?');
  });
});

describe('GET /v1/admin/autofill-reports?group=pattern', () => {
  it('lists top unresolved fields per (platform, label, type) with the AI-resolved key, and the rule candidates', async () => {
    await user(ADMIN);
    const PX = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': ADMIN };
    const u = await user();
    const b = { authorization: `Bearer ${(await call(u.cookie, 'POST', '/v1/auth/extension-token')).json().token}`, origin: 'chrome-extension://abc' };
    const q = { label: 'Name of your referrer', field: { type: 'text', tag: 'input' } };
    await call(null, 'POST', '/v1/extension/field-reports', { reports: [
      report({ ...q, host: 'a.example.com', canonical: '', reason: 'no_match' }),
      report({ ...q, host: 'b.example.com', canonical: '', reason: 'no_match' }),
      report({ ...q, host: 'b.example.com', canonical: 'currentCompany', reason: 'ai_mapped' }),
      report({ label: 'Consent', host: 'a.example.com', canonical: 'consent', reason: 'needs_user' }),
    ] }, b);
    const out = (await call(null, 'GET', '/v1/admin/autofill-reports?group=pattern', undefined, PX)).json();
    expect(out.patterns).toHaveLength(1); // needs_user is by design, not a gap
    expect(out.patterns[0]).toMatchObject({ ats: 'greenhouse', label: 'Name of your referrer', type: 'text', unresolved: 2, ai_resolved: 1, ai_keys: ['currentCompany'] });
    expect(out.rules).toEqual([]);
    expect(JSON.stringify(out)).not.toContain('secret@x.com');
  });
});

describe('POST /v1/auth/extension-token/refresh', () => {
  it('swaps a live extension token for a fresh one, and refuses cookies and garbage', async () => {
    const u = await user();
    const minted = (await call(u.cookie, 'POST', '/v1/auth/extension-token')).json();
    const bearer = { authorization: `Bearer ${minted.token}`, origin: 'chrome-extension://abc' };
    const r = await call(null, 'POST', '/v1/auth/extension-token/refresh', {}, bearer);
    expect(r.statusCode).toBe(200);
    expect(r.json().token).toMatch(/^cae_/);
    expect(r.json().email).toContain('@example.com');
    expect((await call(u.cookie, 'POST', '/v1/auth/extension-token/refresh', {})).statusCode).toBe(401);
    expect((await call(null, 'POST', '/v1/auth/extension-token/refresh', {}, { authorization: 'Bearer cae_junk', origin: 'chrome-extension://abc' })).statusCode).toBe(401);
  });
  it('stops working once the owner signs out', async () => {
    const u = await user();
    const minted = (await call(u.cookie, 'POST', '/v1/auth/extension-token')).json();
    const bearer = { authorization: `Bearer ${minted.token}`, origin: 'chrome-extension://abc' };
    expect((await call(null, 'POST', '/v1/auth/extension-token/refresh', {}, bearer)).statusCode).toBe(200);
    await call(u.cookie, 'POST', '/v1/auth/signout', {});
    expect((await call(null, 'POST', '/v1/auth/extension-token/refresh', {}, bearer)).statusCode).toBe(401);
  });
});
