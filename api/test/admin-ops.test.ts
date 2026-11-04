import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, { computeJobFingerprint } from '../src/app';
import { pool } from '../src/db';

const ORIGIN = 'http://localhost:5173';
const ADMIN = 'owner@example.com';
const PX = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': ADMIN };
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { origin: ORIGIN, 'content-type': 'application/json', ...PX }, payload: body === undefined ? undefined : JSON.stringify(body) });
const anon = (url: string) => app.inject({ method: 'GET', url });

const mkUser = async (email = `u${crypto.randomUUID().slice(0, 8)}@example.com`) =>
  (await pool.query(`INSERT INTO users (email, email_verified, sign_in_method) VALUES ($1, TRUE, 'email') RETURNING id`, [email])).rows[0].id as string;
const mkJob = async (company = 'Acme', title = 'Dev') => {
  const url = `https://jobs.example.com/${crypto.randomUUID()}`;
  return (await pool.query(
    `INSERT INTO jobs (id, job_fingerprint, company, title, url, status) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'active') RETURNING id`,
    [computeJobFingerprint(url), company, title, url])).rows[0].id as string;
};

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  process.env.ADMIN_PROXY_TOKEN = 'proxy-secret-for-tests';
  await app.ready();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, jobs, admin_audit, announcements CASCADE');
});

describe('report triage', () => {
  it('filters by status, type and date, triages with a note, bulk-handles, counts and audits', async () => {
    const u = await mkUser();
    const job = await mkJob();
    await pool.query(`INSERT INTO app_feedback (user_id, kind, message, job_id, ip_hash, created_at) VALUES ($1, 'bug', 'b1', $2, 'h', now() - interval '3 days')`, [u, job]);
    await pool.query(`INSERT INTO app_feedback (user_id, kind, message, ip_hash) VALUES ($1, 'idea', 'i1', 'h')`, [u]);
    await pool.query(`INSERT INTO job_reports (job_id, reporter_ip_hash, reason, details) VALUES ($1, 'ip1', 'dead_link', 'gone')`, [job]);
    let r = (await call('GET', '/v1/admin/reports')).json();
    expect(r.counts).toEqual({ new: 3, seen: 0, handled: 0, dismissed: 0 });
    expect((await call('GET', '/v1/admin/overview')).json()).toMatchObject({ reports_unread: 3, reports: { new: 3 } });
    expect((await call('GET', '/v1/admin/reports?type=idea')).json().items).toHaveLength(1);
    expect((await call('GET', '/v1/admin/reports?type=job_report')).json().items[0]).toMatchObject({ source: 'job_report', job: { id: job, hidden: false } });
    expect((await call('GET', `/v1/admin/reports?from=${encodeURIComponent(new Date(Date.now() - 86400e3).toISOString())}`)).json().items).toHaveLength(2);
    expect((await call('GET', '/v1/admin/reports?status=bogus')).statusCode).toBe(400);

    const bug = r.items.find((i: any) => i.type === 'bug');
    const p = await call('PATCH', `/v1/admin/reports/feedback/${bug.id}`, { status: 'handled', note: 'fixed in 1.2' });
    expect(p.statusCode).toBe(200);
    expect(p.json().report).toMatchObject({ status: 'handled', admin_note: 'fixed in 1.2', handled_by: ADMIN });
    expect(p.json().report.handled_at).toBeTruthy();
    // back to seen clears who handled it; a note alone keeps the status
    await call('PATCH', `/v1/admin/reports/feedback/${bug.id}`, { status: 'seen' });
    expect((await call('PATCH', `/v1/admin/reports/feedback/${bug.id}`, { note: '' })).json().report).toMatchObject({ status: 'seen', admin_note: null, handled_by: null });
    expect((await call('PATCH', `/v1/admin/reports/feedback/${bug.id}`, {})).statusCode).toBe(400);
    expect((await call('PATCH', `/v1/admin/reports/nope/${bug.id}`, { status: 'seen' })).statusCode).toBe(404);
    expect((await call('PATCH', `/v1/admin/reports/feedback/${crypto.randomUUID()}`, { status: 'seen' })).statusCode).toBe(404);

    r = (await call('GET', '/v1/admin/reports')).json();
    const b = await call('POST', '/v1/admin/reports/bulk', { status: 'handled', items: r.items.map((i: any) => ({ source: i.source, id: i.id })) });
    expect(b.json()).toMatchObject({ changed: 3, counts: { new: 0, handled: 3 } });
    expect((await call('GET', '/v1/admin/reports?status=handled')).json().items).toHaveLength(3);
    expect((await call('POST', '/v1/admin/reports/bulk', { status: 'seen', items: [{ source: 'x', id: crypto.randomUUID() }] })).statusCode).toBe(400);

    // hiding the job shows on the report
    await call('POST', `/v1/admin/jobs/${job}/hide`, { reason: 'dead' });
    expect((await call('GET', '/v1/admin/reports?type=job_report')).json().items[0].job.hidden).toBe(true);
    const actions = (await pool.query('SELECT action FROM admin_audit ORDER BY id')).rows.map((x) => x.action);
    expect(actions).toEqual(['report_update', 'report_update', 'report_update', 'reports_bulk', 'hide_job']);
    // mark all seen touches only new
    await pool.query(`INSERT INTO app_feedback (kind, message, ip_hash) VALUES ('other', 'x', 'h')`);
    expect((await call('POST', '/v1/admin/reports/seen')).json()).toMatchObject({ count: 1, counts: { new: 0, seen: 1, handled: 3 } });
  });
});

describe('announcement banner', () => {
  it('serves null, the live banner, honours the window and active flag, validates, audits', async () => {
    const pub = async () => { const r = await anon('/v1/announcement'); return { r, body: r.json() }; };
    let x = await pub();
    expect(x.body).toBeNull();
    expect(x.r.headers['cache-control']).toBe('public, max-age=30');
    expect((await call('PUT', '/v1/admin/announcement', { text: '' })).statusCode).toBe(400);
    expect((await call('PUT', '/v1/admin/announcement', { text: 'x'.repeat(201) })).statusCode).toBe(400);
    for (const bad of ['javascript:alert(1)', '//evil.com', 'http://insecure.com', '/ spaced', 'data:text/html,x'])
      expect((await call('PUT', '/v1/admin/announcement', { text: 'hi', link_href: bad })).statusCode, bad).toBe(400);
    expect((await call('PUT', '/v1/admin/announcement', { text: 'hi', starts_at: '2030-01-02T00:00:00Z', ends_at: '2030-01-01T00:00:00Z' })).statusCode).toBe(400);

    const put = await call('PUT', '/v1/admin/announcement', { text: '  Maintenance\n tonight ', severity: 'warning', link_href: '/status', link_label: 'Status' });
    expect(put.json()).toEqual({ ok: true, live: true });
    x = await pub();
    expect(x.body).toEqual({ id: expect.any(String), text: 'Maintenance tonight', severity: 'warning', link: { href: '/status', label: 'Status' } });
    expect(Object.keys(x.body).sort()).toEqual(['id', 'link', 'severity', 'text']);
    const id1 = x.body.id;
    await call('PUT', '/v1/admin/announcement', { text: 'Hello', link_href: 'https://example.com/a' });
    x = await pub();
    expect(x.body).toMatchObject({ severity: 'info', link: { href: 'https://example.com/a', label: 'Learn more' } });
    expect(x.body.id).not.toBe(id1);
    // window and active flag
    await call('PUT', '/v1/admin/announcement', { text: 'Later', starts_at: new Date(Date.now() + 3600e3).toISOString() });
    expect((await pub()).body).toBeNull();
    await call('PUT', '/v1/admin/announcement', { text: 'Over', ends_at: new Date(Date.now() - 3600e3).toISOString() });
    expect((await pub()).body).toBeNull();
    await call('PUT', '/v1/admin/announcement', { text: 'Off', active: false });
    expect((await pub()).body).toBeNull();
    expect((await call('GET', '/v1/admin/announcement')).json()).toMatchObject({ live: false, announcement: { text: 'Off', active: false } });
    expect((await call('GET', '/v1/admin/overview')).json().announcement).toMatchObject({ text: 'Off', live: false });
    await call('PUT', '/v1/admin/announcement', { text: 'On' });
    const idOn = (await pub()).body.id;
    expect((await call('DELETE', '/v1/admin/announcement')).statusCode).toBe(204);
    expect((await pub()).body).toBeNull();
    await call('PUT', '/v1/admin/announcement', { text: 'On' });
    expect((await pub()).body.id).not.toBe(idOn); // a re-set banner never reuses a dismissed id
    const actions = new Set((await pool.query('SELECT action FROM admin_audit')).rows.map((r) => r.action));
    expect(actions).toEqual(new Set(['announcement_set', 'announcement_clear']));
  });
});

describe('user activity timeline', () => {
  it('merges the sources newest first, filters by type, pages by keyset, and holds no private content', async () => {
    const u = await mkUser('tl@example.com');
    const job = await mkJob('Globex', 'Engineer');
    const ago = (m: number) => `now() - interval '${m} minutes'`;
    await pool.query(`INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES ('sess-aaaaaaaaaaaaaaaaaaaa', $1, ${ago(50)}, now() + interval '1 day', 'Firefox/120')`, [u]);
    await pool.query(`INSERT INTO resumes (user_id, filename, content_type, size, sha256, storage_key, text, data, created_at) VALUES ($1, 'cv.pdf', 'application/pdf', 10, 'x', 'k', 'SECRET RESUME TEXT', '{}', ${ago(40)})`, [u]);
    await pool.query(`INSERT INTO ai_requests (id, user_id, feature, credits, status, created_at) VALUES (gen_random_uuid(), $1, 'cover_letter', 1, 'ok', ${ago(30)}), (gen_random_uuid(), $1, 'evaluate', 0, 'upstream_error', ${ago(29)})`, [u]);
    await pool.query(`INSERT INTO user_drafts (user_id, key_hash, kind, data, saved_at) VALUES ($1, 'abcdef0123456789zz', 'cover_letter', 'SECRET DRAFT BODY', ${ago(20)})`, [u]);
    // three pipeline rows with the very same timestamp: the keyset must not skip or repeat them across pages
    for (const [i, st, src] of [[1, 'APPLIED', 'extension'], [2, 'SAVED', 'web'], [3, 'SAVED', 'extension']] as const)
      await pool.query(`INSERT INTO user_pipeline (user_id, id, job_id, status, data, source, created_at, updated_at) VALUES ($1, $2, $3, $4, '\\x00', $5, ${ago(10)}, ${ago(10)})`, [u, `p${i}`, job, st, src]);
    await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_start, current_period_end, created_at)
      VALUES ($1, 'razorpay', 'sub_1', 'pro', 'active', 'month', 'INR', 299, now(), now() + interval '30 days', ${ago(8)})`, [u]);
    await pool.query(`INSERT INTO app_feedback (user_id, kind, message, ip_hash, created_at) VALUES ($1, 'bug', 'SECRET FEEDBACK BODY', 'h', ${ago(5)})`, [u]);
    await pool.query(`INSERT INTO admin_audit (admin_email, action, target, detail, created_at) VALUES ($1, 'grant_pass', $2, '{"plan":"pro","days":7}', ${ago(2)})`, [ADMIN, u]);
    await pool.query(`INSERT INTO admin_audit (admin_email, action, target) VALUES ($1, 'grant_pass', $2)`, [ADMIN, crypto.randomUUID()]); // another user's

    const url = `/v1/admin/users/${u}/activity`;
    const all = await call('GET', `${url}?limit=100`);
    expect(all.statusCode).toBe(200);
    for (const secret of ['SECRET RESUME TEXT', 'SECRET DRAFT BODY', 'SECRET FEEDBACK BODY']) expect(all.body).not.toContain(secret);
    const items = all.json().items;
    expect(items.map((i: any) => i.type)).toEqual(['account', 'admin', 'report', 'payment', 'pipeline', 'pipeline', 'pipeline', 'draft', 'ai', 'ai', 'resume', 'signin']);
    expect(items[1].meta).toMatchObject({ action: 'grant_pass', by: ADMIN });
    expect(items.find((i: any) => i.type === 'ai' && !i.meta.ok).meta).toMatchObject({ feature: 'evaluate', status: 'upstream_error' });
    expect(items.find((i: any) => i.type === 'resume').title).toContain('structured');
    expect(items.find((i: any) => i.type === 'pipeline').meta).toMatchObject({ company: 'Globex', job: 'Engineer' });
    expect(all.json().pipeline).toEqual({ APPLIED: { count: 1, extension: 1 }, SAVED: { count: 2, extension: 1 } });
    expect(all.json().next).toBeNull();

    // keyset paging, page size 2 and 5 (the tied pipeline rows straddle a boundary), no repeats, no gaps
    for (const size of [2, 5]) {
      const seen: string[] = [];
      let next: string | null = null;
      do {
        const pg: any = (await call('GET', `${url}?limit=${size}${next ? `&before=${encodeURIComponent(next)}` : ''}`)).json();
        seen.push(...pg.items.map((i: any) => i.k));
        next = pg.next;
      } while (next);
      expect(seen, `size ${size}`).toEqual(items.map((i: any) => i.k));
    }
    expect((await call('GET', `${url}?types=ai,pipeline`)).json().items.map((i: any) => i.type)).toEqual(['pipeline', 'pipeline', 'pipeline', 'ai', 'ai']);
    expect((await call('GET', `${url}?types=nope`)).statusCode).toBe(400);
    expect((await call('GET', `${url}?before=yesterday`)).statusCode).toBe(400);
    expect((await call('GET', `/v1/admin/users/${crypto.randomUUID()}/activity`)).statusCode).toBe(404);
    expect((await call('GET', '/v1/admin/users/nope/activity')).statusCode).toBe(404);
  });
});
