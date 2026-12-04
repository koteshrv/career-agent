import crypto from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { hashClientIp } from '../src/app';
import { pool } from '../src/db';
import webpush from 'web-push';
import { notifyMatchAlert, notifyUser } from '../src/saas/notifications';
import { authHook } from './helpers';

authHook(app);
const json = { origin: 'http://localhost:5173', 'content-type': 'application/json' };
const ADMIN = 'owner@example.com';
const PROXY = 'proxy-secret-for-tests';

let n = 0;
type U = { id: string; email: string; cookie: string };
async function user(email = `u${++n}-${Date.now()}@example.com`): Promise<U> {
  const { rows } = await pool.query(`INSERT INTO users (email, email_verified, sign_in_method) VALUES ($1, TRUE, 'email') RETURNING id`, [email]);
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id, user_id, expires_at, ip_hash) VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)`,
    [crypto.createHash('sha256').update(token).digest('hex'), rows[0].id, hashClientIp(`8.8.${++n}.7`)]
  );
  return { id: rows[0].id, email, cookie: `ca_session=${token}` };
}
const as = (u: U | null, method: 'GET' | 'POST', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { ...json, ...(u ? { cookie: u.cookie } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
const adm = (method: 'GET' | 'POST', url: string, body?: unknown) =>
  app.inject({ method, url, headers: { ...json, 'x-admin-proxy-token': PROXY, 'x-admin-proxy-email': ADMIN }, payload: body === undefined ? undefined : JSON.stringify(body) });
const send = async (body: Record<string, unknown>) => (await adm('POST', '/v1/admin/notifications', { kind: 'platform', title: 'Hello', ...body })).json();

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  process.env.ADMIN_PROXY_TOKEN = PROXY;
  await app.ready();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users, notifications, admin_audit CASCADE');
});

describe('user routes', () => {
  it('needs a session', async () => {
    for (const [m, url] of [['GET', '/v1/notifications'], ['GET', '/v1/notifications/unread-count'], ['POST', '/v1/notifications/read-all'], ['POST', `/v1/notifications/${crypto.randomUUID()}/viewed`]] as const) {
      expect((await as(null, m, url)).statusCode, `${m} ${url}`).toBe(401);
    }
  });

  it('lists newest first with the unread count, and marks viewed, clicked and all read', async () => {
    const a = await user();
    await notifyUser(a.id, { kind: 'suggestion', title: 'Older' });
    await new Promise((r) => setTimeout(r, 5));
    await notifyUser(a.id, { kind: 'alert', title: 'Newer', body: 'b', link: '/matches' });
    await notifyUser(a.id, { kind: 'alert', title: 'Newest' });

    const list = (await as(a, 'GET', '/v1/notifications')).json();
    expect(list.unread).toBe(3);
    expect(list.notifications.map((x: any) => x.title)).toEqual(['Newest', 'Newer', 'Older']);
    expect(list.notifications[1]).toMatchObject({ kind: 'alert', body: 'b', link: '/matches', viewed_at: null, clicked_at: null });
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 3 });

    const [newest, newer] = list.notifications;
    expect((await as(a, 'POST', `/v1/notifications/${newest.id}/viewed`)).statusCode).toBe(204);
    expect((await as(a, 'POST', `/v1/notifications/${newest.id}/viewed`)).statusCode).toBe(204); // idempotent
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 2 });

    expect((await as(a, 'POST', `/v1/notifications/${newer.id}/clicked`)).statusCode).toBe(204); // a click is a view too
    const row = (await as(a, 'GET', '/v1/notifications')).json().notifications.find((x: any) => x.id === newer.id);
    expect(row.viewed_at).toBeTruthy();
    expect(row.clicked_at).toBeTruthy();
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 1 });

    expect((await as(a, 'POST', '/v1/notifications/read-all')).json()).toMatchObject({ updated: 1, unread: 0 });
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 0 });
  });

  it('pages with limit and before', async () => {
    const a = await user();
    for (const t of ['one', 'two', 'three']) { await notifyUser(a.id, { kind: 'alert', title: t }); await new Promise((r) => setTimeout(r, 5)); }
    const first = (await as(a, 'GET', '/v1/notifications?limit=2')).json();
    expect(first.notifications.map((x: any) => x.title)).toEqual(['three', 'two']);
    const next = (await as(a, 'GET', `/v1/notifications?limit=2&before=${encodeURIComponent(first.notifications[1].created_at)}`)).json();
    expect(next.notifications.map((x: any) => x.title)).toEqual(['one']);
    expect((await as(a, 'GET', '/v1/notifications?before=nope')).statusCode).toBe(400);
  });

  it("never shows or changes another user's state", async () => {
    const a = await user(), b = await user();
    await notifyUser(a.id, { kind: 'alert', title: 'For A' });
    const id = (await as(a, 'GET', '/v1/notifications')).json().notifications[0].id;

    expect((await as(b, 'GET', '/v1/notifications')).json()).toEqual({ notifications: [], unread: 0 });
    expect((await as(b, 'POST', `/v1/notifications/${id}/viewed`)).statusCode).toBe(404);
    expect((await as(b, 'POST', `/v1/notifications/${id}/clicked`)).statusCode).toBe(404);
    expect((await as(b, 'POST', '/v1/notifications/read-all')).json().updated).toBe(0);
    expect((await as(b, 'POST', '/v1/notifications/not-a-uuid/viewed')).statusCode).toBe(404);
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 1 }); // A's row is untouched
  });
});

describe('admin routes', () => {
  it('are closed to everyone but the dashboard proxy (the admin guard answers 401, also for a signed-in user)', async () => {
    const plain = await user();
    const id = crypto.randomUUID();
    for (const [m, url, body] of [['POST', '/v1/admin/notifications', { kind: 'platform', title: 'x' }], ['GET', '/v1/admin/notifications'], ['GET', `/v1/admin/notifications/${id}`]] as const) {
      expect((await as(null, m, url, body)).statusCode, `${m} ${url} signed out`).toBe(401);
      expect((await as(plain, m, url, body)).statusCode, `${m} ${url} user`).toBe(401);
    }
    expect((await pool.query('SELECT 1 FROM notifications')).rowCount).toBe(0);
  });

  it('validates a broadcast', async () => {
    const bad = (body: Record<string, unknown>) => adm('POST', '/v1/admin/notifications', body).then((r) => r.statusCode);
    expect(await bad({ kind: 'nope', title: 'x' })).toBe(400);
    expect(await bad({ kind: 'platform', title: '   ' })).toBe(400);
    expect(await bad({ kind: 'platform', title: 'x'.repeat(121) })).toBe(400);
    expect(await bad({ kind: 'platform', title: 'x', body: 'y'.repeat(601) })).toBe(400);
    expect(await bad({ kind: 'platform', title: 'x', link: 'javascript:alert(1)' })).toBe(400);
    expect(await bad({ kind: 'platform', title: 'x', link: '//evil.example' })).toBe(400);
    expect(await bad({ kind: 'platform', title: 'x', active_days: 0 })).toBe(400);
    expect(await bad({ kind: 'platform', title: 'x', link: '/pricing', active_days: 7 })).toBe(200);
  });

  it('delivers to every live user, stores the body once, and audits', async () => {
    const [a, b] = [await user(), await user()];
    const gone = await user();
    await pool.query('UPDATE users SET deleted_at = now() WHERE id = $1', [gone.id]);
    const sent = await send({ title: 'Maintenance', body: 'Tonight', link: 'https://careeragent.fyi/status' });
    expect(sent.delivered).toBe(2); // the deleted account is skipped
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM notifications')).rows[0].n).toBe(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM user_notifications')).rows[0].n).toBe(2);
    expect((await as(a, 'GET', '/v1/notifications')).json().notifications[0]).toMatchObject({ kind: 'platform', title: 'Maintenance', body: 'Tonight', link: 'https://careeragent.fyi/status' });
    expect((await as(b, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 1 });
    expect((await pool.query(`SELECT 1 FROM admin_audit WHERE action = 'notification_broadcast'`)).rowCount).toBe(1);
  });

  it('targets users who signed in within active_days', async () => {
    const recent = await user(), stale = await user(), never = await user();
    await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '40 days' WHERE user_id = $1`, [stale.id]);
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [never.id]);
    const sent = await send({ title: 'Come back', active_days: 30 });
    expect(sent.delivered).toBe(1);
    expect((await as(recent, 'GET', '/v1/notifications/unread-count')).json().unread).toBe(1);
    expect((await pool.query('SELECT 1 FROM user_notifications WHERE user_id = ANY($1)', [[stale.id, never.id]])).rowCount).toBe(0);
  });

  it('counts delivered, viewed and clicked, and lists who did what', async () => {
    const [a, b, c] = [await user(), await user(), await user()];
    const one = await send({ title: 'One', link: '/pricing' });
    const two = await send({ title: 'Two' });
    const idOf = async (u: U, title: string) => (await as(u, 'GET', '/v1/notifications')).json().notifications.find((x: any) => x.title === title).id;

    await as(a, 'POST', `/v1/notifications/${await idOf(a, 'One')}/viewed`);
    await as(b, 'POST', `/v1/notifications/${await idOf(b, 'One')}/clicked`);
    await as(c, 'POST', '/v1/notifications/read-all');

    const list = (await adm('GET', '/v1/admin/notifications')).json().broadcasts;
    expect(list.map((x: any) => x.title)).toEqual(['Two', 'One']); // newest first
    expect(list.find((x: any) => x.id === one.id)).toMatchObject({ delivered: 3, viewed: 3, clicked: 1, created_by: ADMIN });
    expect(list.find((x: any) => x.id === two.id)).toMatchObject({ delivered: 3, viewed: 1, clicked: 0 });

    const detail = (await adm('GET', `/v1/admin/notifications/${one.id}`)).json();
    expect(detail.broadcast).toMatchObject({ title: 'One', delivered: 3, viewed: 3, clicked: 1 });
    expect(detail.viewers.map((v: any) => v.email).sort()).toEqual([a.email, b.email, c.email].sort());
    expect(detail.clickers).toHaveLength(1);
    expect(detail.clickers[0]).toMatchObject({ user_id: b.id, email: b.email });
    expect(detail.clickers[0].at).toBeTruthy();
    expect((await adm('GET', `/v1/admin/notifications/${crypto.randomUUID()}`)).statusCode).toBe(404);
    expect((await adm('GET', '/v1/admin/notifications/nope')).statusCode).toBe(404);
  });

  it('does not list per-user notes as broadcasts', async () => {
    const a = await user();
    await notifyUser(a.id, { kind: 'alert', title: 'Mine' });
    expect((await adm('GET', '/v1/admin/notifications')).json().broadcasts).toEqual([]);
    const id = (await pool.query('SELECT id FROM notifications')).rows[0].id;
    expect((await adm('GET', `/v1/admin/notifications/${id}`)).statusCode).toBe(404);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
});

describe('match alert coalescing and cooldown', () => {
  it('updates existing unread alert in place instead of stacking, and respects cooldown after read', async () => {
    const a = await user();

    expect(await notifyMatchAlert(a.id, { title: '2 new matches', body: 'First batch', link: '/matches' })).toBe('inserted');
    expect(await notifyMatchAlert(a.id, { title: '5 new matches', body: 'Updated batch', link: '/matches' })).toBe('coalesced');

    const list = (await as(a, 'GET', '/v1/notifications')).json();
    expect(list.unread).toBe(1);
    expect(list.notifications).toHaveLength(1);
    expect(list.notifications[0]).toMatchObject({ kind: 'alert', title: '5 new matches', body: 'Updated batch', link: '/matches' });

    // Mark as read, then verify cooldown skips immediate follow-up
    await as(a, 'POST', '/v1/notifications/read-all');
    expect(await notifyMatchAlert(a.id, { title: '1 new match', body: 'Immediate', link: '/matches' })).toBe('skipped');
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 0 });

    // With cooldown elapsed (0ms), inserts a fresh unread alert
    expect(await notifyMatchAlert(a.id, { title: '3 new matches', body: 'Later batch', link: '/matches' }, undefined, 0)).toBe('inserted');
    expect((await as(a, 'GET', '/v1/notifications/unread-count')).json()).toEqual({ unread: 1 });
  });
});

describe('admin broadcast push', () => {
  it('delivers web push notifications to subscribed users when push is enabled', async () => {
    process.env.VAPID_PUBLIC_KEY = 'BPublicKey';
    process.env.VAPID_PRIVATE_KEY = 'private';
    const sentPush: { endpoint: string; payload: any }[] = [];
    vi.spyOn(webpush, 'sendNotification').mockImplementation(async (s: any, payload: any) => {
      sentPush.push({ endpoint: s.endpoint, payload: JSON.parse(payload) });
      return { statusCode: 201, body: '', headers: {} };
    });

    const a = await user();
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)`,
      [a.id, 'https://push.example/sub/broadcast-1', 'BPx'.padEnd(40, 'a'), 'authauthauth']
    );

    const preview = (await adm('GET', '/v1/admin/notifications/preview')).json();
    expect(preview).toMatchObject({ recipients: 1, push_recipients: 1, push_configured: true });

    const res = await send({ title: 'Faster AI', body: 'Up to 7x faster', link: '/drafts', push: true });
    expect(res.push).toBe(true);

    // Wait briefly for fire-and-forget pushBroadcast promise
    await vi.waitFor(() => expect(sentPush).toHaveLength(1));
    expect(sentPush[0].payload).toMatchObject({
      title: 'Faster AI',
      body: 'Up to 7x faster',
      url: '/drafts',
      tag: `broadcast-${res.id}`,
    });
  });
});
