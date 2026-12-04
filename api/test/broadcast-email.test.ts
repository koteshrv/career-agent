import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { hashClientIp } from '../src/app';
import { config } from '../src/config';
import { pool } from '../src/db';
import { broadcastMailIdle, drainBroadcastMail, webhookSecret } from '../src/saas/mail';
import { authHook } from './helpers';

// "Also send as email" on an admin broadcast, with Brevo mocked (fetch to api.brevo.com).
authHook(app);
const json = { origin: 'http://localhost:5173', 'content-type': 'application/json' };
const ADMIN = 'owner@example.com';
const PROXY = 'proxy-secret-for-tests';
const log = { warn: () => {} };

let n = 0;
async function user(over: { verified?: boolean; optedOut?: boolean; deleted?: boolean; email?: string } = {}) {
  const email = over.email ?? `m${++n}-${Date.now()}@example.com`;
  const { rows } = await pool.query(
    `INSERT INTO users (email, email_verified, sign_in_method, email_opt_out_at, deleted_at)
     VALUES ($1, $2, 'email', $3, $4) RETURNING id`,
    [email, over.verified ?? true, over.optedOut ? new Date() : null, over.deleted ? new Date() : null]
  );
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(`INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
    [crypto.createHash('sha256').update(token).digest('hex'), rows[0].id, hashClientIp(`7.7.${++n}.7`)]);
  return { id: rows[0].id as string, email, cookie: `ca_session=${token}` };
}
const adm = (method: 'GET' | 'POST', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { ...json, 'x-admin-proxy-token': PROXY, 'x-admin-proxy-email': ADMIN }, payload: body === undefined ? undefined : JSON.stringify(body) });
const asUser = (cookie: string | null, method: 'GET' | 'POST', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { ...json, ...(cookie ? { cookie } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
const send = async (body: Record<string, unknown> = {}) => {
  const res = await adm('POST', '/v1/admin/notifications', { kind: 'platform', title: 'Big news', body: 'Line one.\n\nLine <two>.', link: '/matches', email: true, ...body });
  await broadcastMailIdle(); // the mail goes out in the background after the response
  return res;
};
const logRows = async (id: string) => (await pool.query(`SELECT * FROM email_log WHERE notification_id = $1 ORDER BY id`, [id])).rows;

type Sent = { to: string; subject: string; html: string; text: string; headers: Record<string, string>; tags: string[] };
let calls: Sent[] = [];
let brevoStatus: number[] = []; // scripted responses, then 201
const realFetch = globalThis.fetch;
const origKey = config.brevoApiKey;

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  process.env.ADMIN_PROXY_TOKEN = PROXY;
  config.brevoApiKey = 'test-brevo-key';
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    if (!String(input).startsWith('https://api.brevo.com/')) return realFetch(input, init);
    const b = JSON.parse(init.body);
    const status = brevoStatus.shift() ?? 201;
    if (status < 300) calls.push({ to: b.to[0].email, subject: b.subject, html: b.htmlContent, text: b.textContent, headers: b.headers, tags: b.tags });
    return new Response(JSON.stringify({ messageId: `<mid-${calls.length}-${crypto.randomUUID()}@brevo>` }), { status });
  });
  await app.ready();
});
afterAll(() => { vi.unstubAllGlobals(); config.brevoApiKey = origKey; });
beforeEach(async () => {
  calls = []; brevoStatus = [];
  await pool.query('TRUNCATE users, notifications, admin_audit CASCADE');
});
afterEach(() => broadcastMailIdle());

describe('POST /v1/admin/notifications with email', () => {
  it('without email: in-app only, Brevo never called', async () => {
    await user(); await user();
    const r = (await send({ email: undefined })).json();
    expect(r).toMatchObject({ delivered: 2, email: false, email_queued: 0 });
    expect(calls).toHaveLength(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM email_log')).rows[0].n).toBe(0);
  });

  it('mails only users who pass OK_USER: not opted out, deleted, unverified or @invalid', async () => {
    const a = await user(), b = await user();
    await user({ optedOut: true }); await user({ deleted: true }); await user({ verified: false }); await user({ email: `x${Date.now()}@invalid` });
    const r = (await send()).json();
    expect(r.email_queued).toBe(2);
    expect(calls.map((c) => c.to).sort()).toEqual([a.email, b.email].sort());
    expect(calls).toHaveLength(2);
    const rows = await logRows(r.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((x) => x.campaign === `broadcast_${r.id}` && x.status === 'sent' && x.provider_id)).toBe(true);
    // the opted-out and unverified users still got the in-app notification
    expect((await pool.query('SELECT count(*)::int AS n FROM user_notifications WHERE notification_id = $1', [r.id])).rows[0].n).toBe(5);
  });

  it('subject is the title, the body is escaped, the button is an absolute tagged URL, unsubscribe link and one-click headers are there', async () => {
    const a = await user();
    await send();
    const m = calls[0];
    expect(m.subject).toBe('Big news');
    expect(m.tags).toEqual(['broadcast']);
    expect(m.html).toContain('Line &lt;two&gt;.');
    expect(m.html).not.toContain('Line <two>');
    expect(m.html).toContain(`${config.webAppUrl}/matches?utm_source=email&amp;utm_medium=email&amp;utm_campaign=broadcast`);
    expect(m.text).toContain('utm_campaign=broadcast');
    expect(m.html).toContain('/v1/email/unsubscribe?token=');
    expect(m.headers['List-Unsubscribe']).toContain(encodeURIComponent(a.id));
    expect(m.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('an https link to another site is left as written; no link means no button', async () => {
    await user();
    await send({ link: 'https://example.org/a?b=1' });
    expect(calls[0].html).toContain('https://example.org/a?b=1');
    expect(calls[0].html).not.toContain('utm_campaign=broadcast');
    calls = [];
    await send({ link: undefined, title: 'No link' });
    expect(calls[0].html).not.toContain('>Open</a>');
  });

  it('respects the audience: active_days limits the mail the same way as the in-app delivery', async () => {
    const recent = await user(), old = await user();
    await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '40 days' WHERE user_id = $1`, [old.id]);
    const r = (await send({ active_days: 7 })).json();
    expect(r.delivered).toBe(1);
    expect(calls.map((c) => c.to)).toEqual([recent.email]);
  });

  it('never double-sends: a retry, or two runs at once, mails nobody twice', async () => {
    await user(); await user(); await user();
    const r = (await send()).json();
    expect(calls).toHaveLength(3);
    expect((await drainBroadcastMail(log)).sent).toBe(0);
    await Promise.all([drainBroadcastMail(log), drainBroadcastMail(log)]);
    expect(calls).toHaveLength(3);
    expect(await logRows(r.id)).toHaveLength(3);
    // a pre-existing claim (a crash between claim and send) is never sent again either
    const late = await user();
    await pool.query(`INSERT INTO user_notifications (notification_id, user_id) VALUES ($1, $2)`, [r.id, late.id]);
    await pool.query(`INSERT INTO email_log (user_id, campaign, notification_id) VALUES ($1, $2, $3)`, [late.id, `broadcast_${r.id}`, r.id]);
    await drainBroadcastMail(log);
    expect(calls).toHaveLength(3);
  });

  it('an opt-out after the broadcast but before its mail is honoured', async () => {
    const a = await user(), b = await user();
    const { rows } = await pool.query(`INSERT INTO notifications (kind, title, broadcast, email) VALUES ('platform', 'Queued', TRUE, TRUE) RETURNING id`);
    await pool.query(`INSERT INTO user_notifications (notification_id, user_id) VALUES ($1, $2), ($1, $3)`, [rows[0].id, a.id, b.id]);
    await pool.query('UPDATE users SET email_opt_out_at = now() WHERE id = $1', [b.id]);
    await drainBroadcastMail(log);
    expect(calls.map((c) => c.to)).toEqual([a.email]);
  });

  it('stops at the daily ceiling: sends what fits, the rest stays pending, the next run (after room frees up) finishes it', async () => {
    const out = await user({ optedOut: true });
    await pool.query(`INSERT INTO email_log (user_id, campaign) SELECT $1, 'broadcast_earlier' FROM generate_series(1, 249)`, [out.id]);
    await user(); await user(); await user();
    const r = (await send()).json();
    expect(r.email_queued).toBe(3);
    expect(calls).toHaveLength(1);
    let item = (await adm('GET', '/v1/admin/notifications')).json().broadcasts[0];
    expect(item.email_stats).toMatchObject({ emailed: 1, pending: 2 });
    // 24 hours later the earlier sends no longer count
    await pool.query(`UPDATE email_log SET sent_at = now() - interval '25 hours' WHERE notification_id IS NULL`);
    expect((await drainBroadcastMail(log)).sent).toBe(2);
    expect(calls).toHaveLength(3);
    item = (await adm('GET', '/v1/admin/notifications')).json().broadcasts[0];
    expect(item.email_stats).toMatchObject({ emailed: 3, pending: 0 });
  });

  it('a Brevo outage releases the claim (retried later); a permanent 4xx is marked failed and not retried', async () => {
    const a = await user(), b = await user();
    brevoStatus = [500, 400]; // users are mailed in id order: one transient failure, one permanent
    const r = (await send()).json();
    // the two sends failed: one transient (retryable), one permanent
    const rows = await logRows(r.id);
    expect(rows.map((x) => x.status)).toEqual(['failed']);
    expect(calls).toHaveLength(0);
    await drainBroadcastMail(log);
    expect(calls).toHaveLength(1); // the transient one went out on the retry; the failed one stays failed
    const item = (await adm('GET', '/v1/admin/notifications')).json().broadcasts[0];
    expect(item.email_stats).toMatchObject({ emailed: 1, failed: 1, pending: 0 });
    expect([a.email, b.email]).toContain(calls[0].to);
  });

  it('409 when Brevo is not configured, and nothing is created', async () => {
    await user();
    config.brevoApiKey = '';
    try {
      const res = await adm('POST', '/v1/admin/notifications', { kind: 'platform', title: 'T', email: true });
      expect(res.statusCode).toBe(409);
      expect((await pool.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n).toBe(0);
    } finally { config.brevoApiKey = 'test-brevo-key'; }
  });
});

describe('stats, preview and test mail', () => {
  it('counts emailed, opened and clicked from the Brevo webhook, and lists who opened and clicked', async () => {
    await user(); await user();
    const r = (await send()).json();
    const [first] = await logRows(r.id);
    const key = await webhookSecret();
    const post = (body: unknown) => app.inject({ method: 'POST', url: `/v1/email/webhook?key=${key}`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    expect((await post([{ event: 'opened', 'message-id': first.provider_id }])).statusCode).toBe(200);
    expect((await post({ event: 'click', 'message-id': first.provider_id })).statusCode).toBe(200);
    const list = (await adm('GET', '/v1/admin/notifications')).json().broadcasts[0];
    expect(list).toMatchObject({ email: true, delivered: 2 });
    expect(list.email_stats).toMatchObject({ emailed: 2, opened: 1, clicked: 1, pending: 0, failed: 0 });
    const detail = (await adm('GET', `/v1/admin/notifications/${r.id}`)).json();
    expect(detail.broadcast.email_stats).toMatchObject({ emailed: 2, opened: 1, clicked: 1 });
    expect(detail.email_openers).toHaveLength(1);
    expect(detail.email_clickers).toHaveLength(1);
    expect(calls.map((c) => c.to)).toContain(detail.email_openers[0].email);
  });

  it('a broadcast without email has no email stats', async () => {
    await user();
    await send({ email: false });
    const list = (await adm('GET', '/v1/admin/notifications')).json().broadcasts[0];
    expect(list.email_stats).toBeNull();
    expect((await adm('GET', `/v1/admin/notifications/${list.id}`)).json().email_openers).toEqual([]);
  });

  it('preview counts everyone and the mailable ones, per audience', async () => {
    await user(); await user(); await user({ optedOut: true }); await user({ verified: false }); await user({ deleted: true });
    const old = await user();
    await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '40 days' WHERE user_id = $1`, [old.id]);
    expect((await adm('GET', '/v1/admin/notifications/preview')).json()).toEqual({ recipients: 5, email_recipients: 3, email_configured: true, push_recipients: 0, push_configured: false });
    expect((await adm('GET', '/v1/admin/notifications/preview?active_days=7')).json()).toMatchObject({ recipients: 4, email_recipients: 2 });
    expect((await adm('GET', '/v1/admin/notifications/preview?active_days=0')).statusCode).toBe(400);
  });

  it('test-email sends the rendered mail to the admin only, marked [test], and records nothing', async () => {
    await user();
    const res = await adm('POST', '/v1/admin/notifications/test-email', { title: 'Big news', body: 'Hello', link: '/pricing' });
    expect(res.json()).toEqual({ sent_to: ADMIN });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ to: ADMIN, subject: '[test] Big news' });
    expect(calls[0].html).toContain('utm_campaign=broadcast');
    expect((await pool.query('SELECT count(*)::int AS n FROM email_log')).rows[0].n).toBe(0);
    expect((await adm('POST', '/v1/admin/notifications/test-email', { title: '' })).statusCode).toBe(400);
  });
});

describe('admin guard', () => {
  it('gives 401 to a signed-in non-admin and to no one at all, on every route', async () => {
    const u = await user();
    for (const [m, url, body] of [
      ['POST', '/v1/admin/notifications', { kind: 'platform', title: 'T', email: true }],
      ['GET', '/v1/admin/notifications/preview', undefined],
      ['POST', '/v1/admin/notifications/test-email', { title: 'T' }],
    ] as const) {
      expect((await asUser(u.cookie, m, url, body)).statusCode, `${m} ${url} as user`).toBe(401);
      expect((await asUser(null, m, url, body)).statusCode, `${m} ${url} anonymous`).toBe(401);
    }
    expect(calls).toHaveLength(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM notifications')).rows[0].n).toBe(0);
  });
});
