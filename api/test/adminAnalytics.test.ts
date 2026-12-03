import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app';
import { pool } from '../src/db';
import { _resetMetricsCache } from '../src/saas/adminAnalytics';

const ORIGIN = 'http://localhost:5173';
const ADMIN = 'owner@example.com';
const PX = { 'x-admin-proxy-token': 'proxy-secret-for-tests', 'x-admin-proxy-email': ADMIN };

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...PX },
    payload: body === undefined ? undefined : JSON.stringify(body),
  });

const anon = (url: string) => app.inject({ method: 'GET', url });

const mkUser = async (email = `u${crypto.randomUUID().slice(0, 8)}@example.com`, createdAt = new Date()) => {
  const { rows } = await pool.query(
    `INSERT INTO users (email, email_verified, sign_in_method, created_at) VALUES ($1, TRUE, 'email', $2) RETURNING id`,
    [email, createdAt]
  );
  return rows[0].id as string;
};

const mkSession = async (userId: string, lastSeen = new Date(), expiresAt = new Date(Date.now() + 86400000)) => {
  const id = crypto.randomBytes(16).toString('hex');
  await pool.query(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES ($1, $2, $3, $3, $4)`,
    [id, userId, lastSeen, expiresAt]
  );
  return id;
};

beforeAll(async () => {
  process.env.ADMIN_EMAILS = ADMIN;
  process.env.ADMIN_PROXY_TOKEN = 'proxy-secret-for-tests';
  await app.ready();
});

beforeEach(async () => {
  _resetMetricsCache();
  await pool.query('TRUNCATE users, sessions, ai_requests, user_pipeline CASCADE');
  const { rows } = await pool.query(`SELECT to_regclass('public.product_events') AS tbl`);
  if (rows[0]?.tbl) {
    await pool.query('TRUNCATE product_events CASCADE');
  }
});

describe('Admin analytics endpoints - Auth & Tolerances', () => {
  it('requires admin auth for all endpoints', async () => {
    expect((await anon('/v1/admin/live')).statusCode).toBeGreaterThanOrEqual(401);
    expect((await anon('/v1/admin/activity-feed')).statusCode).toBeGreaterThanOrEqual(401);
    expect((await anon('/v1/admin/metrics/product')).statusCode).toBeGreaterThanOrEqual(401);
  });

  it('validates window query param on /v1/admin/live', async () => {
    const res = await call('GET', '/v1/admin/live?window=15');
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invalid_input');
  });

  it('tolerates missing product_events table without erroring', async () => {
    await pool.query('DROP TABLE IF EXISTS product_events CASCADE');
    const u = await mkUser('active@example.com');
    await mkSession(u, new Date());

    const liveRes = await call('GET', '/v1/admin/live?window=5');
    expect(liveRes.statusCode).toBe(200);
    expect(liveRes.json()).toMatchObject({ window_min: 5, active_users: 1, signed_in_sessions: 1 });

    const feedRes = await call('GET', '/v1/admin/activity-feed');
    expect(feedRes.statusCode).toBe(200);
    // Only the sign-in (read from sessions); nothing from the missing product_events table.
    expect(feedRes.json().items.map((i: any) => i.type)).toEqual(['signin']);

    const metricsRes = await call('GET', '/v1/admin/metrics/product');
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json().dau).toBe(1);
  });

  it('tolerates empty product_events table', async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS product_events (
        id bigserial primary key,
        at timestamptz not null default now(),
        user_id uuid null references users(id) on delete set null,
        name text not null,
        props jsonb not null default '{}',
        route text null,
        status int null
      );
      CREATE INDEX IF NOT EXISTS idx_product_events_at ON product_events (at desc);
      CREATE INDEX IF NOT EXISTS idx_product_events_user_at ON product_events (user_id, at desc);
      CREATE INDEX IF NOT EXISTS idx_product_events_name_at ON product_events (name, at desc);
    `);

    const liveRes = await call('GET', '/v1/admin/live');
    expect(liveRes.statusCode).toBe(200);
    expect(liveRes.json()).toMatchObject({ window_min: 5, active_users: 0, signed_in_sessions: 0, users: [] });

    const feedRes = await call('GET', '/v1/admin/activity-feed');
    expect(feedRes.statusCode).toBe(200);
    expect(feedRes.json().items).toEqual([]);

    const metricsRes = await call('GET', '/v1/admin/metrics/product');
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json().dau).toBe(0);
  });
});

describe('GET /v1/admin/live', () => {
  beforeEach(async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS product_events (
        id bigserial primary key,
        at timestamptz not null default now(),
        user_id uuid null references users(id) on delete set null,
        name text not null,
        props jsonb not null default '{}',
        route text null,
        status int null
      );
    `);
  });

  it('combines active sessions and product_events in window', async () => {
    const u1 = await mkUser('u1@example.com');
    const u2 = await mkUser('u2@example.com');
    const u3 = await mkUser('u3@example.com');

    const now = Date.now();
    // u1: session 2m ago
    await mkSession(u1, new Date(now - 2 * 60000));
    // u2: product_event 3m ago, no active session
    await pool.query(
      `INSERT INTO product_events (user_id, name, at, props) VALUES ($1, 'search', $2, '{"query":"rust"}')`,
      [u2, new Date(now - 3 * 60000)]
    );
    // u3: session 20m ago (outside 5m, inside 30m)
    await mkSession(u3, new Date(now - 20 * 60000));

    // Window 5m
    const res5 = await call('GET', '/v1/admin/live?window=5');
    expect(res5.statusCode).toBe(200);
    const body5 = res5.json();
    expect(body5.window_min).toBe(5);
    expect(body5.active_users).toBe(2);
    expect(body5.signed_in_sessions).toBe(1);
    expect(body5.users).toHaveLength(2);
    expect(body5.users.map((u: any) => u.email).sort()).toEqual(['u1@example.com', 'u2@example.com']);

    const u2Item = body5.users.find((u: any) => u.email === 'u2@example.com');
    expect(u2Item.last_what).toBe('search');
    expect(u2Item.last_at).toBeTruthy();

    // Window 30m
    const res30 = await call('GET', '/v1/admin/live?window=30');
    expect(res30.statusCode).toBe(200);
    expect(res30.json().active_users).toBe(3);
    expect(res30.json().signed_in_sessions).toBe(2);
  });
});

describe('GET /v1/admin/activity-feed', () => {
  beforeEach(async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS product_events (
        id bigserial primary key,
        at timestamptz not null default now(),
        user_id uuid null references users(id) on delete set null,
        name text not null,
        props jsonb not null default '{}',
        route text null,
        status int null
      );
    `);
  });

  it('returns cross-user activity feed and filters by types', async () => {
    const u = await mkUser('u@example.com');
    const t0 = Date.now();

    // Insert product event
    await pool.query(
      `INSERT INTO product_events (id, user_id, name, at, props, status) VALUES (1, $1, 'search', $2, '{"query":"developer"}', 200)`,
      [u, new Date(t0 - 1000)]
    );
    // Insert AI request
    await pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, status, credits, credits_q, created_at)
       VALUES (gen_random_uuid(), $1, 'ai_evaluate', 'gemini-flash', 'ok', 1, 2, $2)`,
      [u, new Date(t0 - 2000)]
    );
    // Insert user pipeline
    await pool.query(
      `INSERT INTO user_pipeline (id, user_id, status, data, created_at, updated_at)
       VALUES ('pipe1', $1, 'APPLIED', '\\x00', $2, $2)`,
      [u, new Date(t0 - 3000)]
    );

    // Unfiltered
    const res = await call('GET', '/v1/admin/activity-feed?limit=10');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items).toHaveLength(3);
    expect(body.items[0]).toMatchObject({ type: 'search', email: 'u@example.com' });
    expect(body.items[1]).toMatchObject({ type: 'ai', email: 'u@example.com', status: 'ok' });
    expect(body.items[2]).toMatchObject({ type: 'application', email: 'u@example.com', status: 'APPLIED' });

    // Filter type=ai
    const aiRes = await call('GET', '/v1/admin/activity-feed?types=ai');
    expect(aiRes.statusCode).toBe(200);
    expect(aiRes.json().items).toHaveLength(1);
    expect(aiRes.json().items[0].type).toBe('ai');

    // Filter type=search
    const searchRes = await call('GET', '/v1/admin/activity-feed?types=search');
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().items).toHaveLength(1);
    expect(searchRes.json().items[0].type).toBe('search');
  });

  it('supports cursor pagination with limit and before', async () => {
    const u = await mkUser('page@example.com');
    const t0 = Date.now();

    for (let i = 0; i < 5; i++) {
      await pool.query(
        `INSERT INTO product_events (id, user_id, name, at, props) VALUES ($1, $2, 'search', $3, '{}')`,
        [100 + i, u, new Date(t0 - i * 1000)]
      );
    }

    // Page 1: limit 2
    const p1 = (await call('GET', '/v1/admin/activity-feed?limit=2')).json();
    expect(p1.items).toHaveLength(2);
    expect(p1.next).toBeTruthy();

    // Page 2: with before cursor
    const p2 = (await call('GET', `/v1/admin/activity-feed?limit=2&before=${encodeURIComponent(p1.next)}`)).json();
    expect(p2.items).toHaveLength(2);
    expect(p2.next).toBeTruthy();

    // Ensure no overlap between page 1 and page 2
    const p1Keys = p1.items.map((i: any) => i.at);
    const p2Keys = p2.items.map((i: any) => i.at);
    for (const k of p2Keys) {
      expect(p1Keys).not.toContain(k);
    }
  });
});

describe('GET /v1/admin/metrics/product', () => {
  beforeEach(async () => {
    _resetMetricsCache();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS product_events (
        id bigserial primary key,
        at timestamptz not null default now(),
        user_id uuid null references users(id) on delete set null,
        name text not null,
        props jsonb not null default '{}',
        route text null,
        status int null
      );
    `);
  });

  it('calculates DAU, WAU, series, top users, retention, funnel and AI metrics', async () => {
    const now = Date.now();
    const u = await mkUser('metrics@example.com', new Date(now - 2 * 86400000));
    await mkSession(u, new Date(now - 1000));

    // Product events
    await pool.query(
      `INSERT INTO product_events (user_id, name, at, props) VALUES
       ($1, 'search', now() - interval '1 hour', '{}'),
       ($1, 'apply_click', now() - interval '2 hours', '{}'),
       ($1, 'out_of_credits', now() - interval '3 hours', '{}')`,
      [u]
    );

    // AI request
    await pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, status, credits, credits_q, created_at)
       VALUES (gen_random_uuid(), $1, 'ai_evaluate', 'gemini', 'ok', 1, 2, now() - interval '1 hour'),
              (gen_random_uuid(), $1, 'ai_evaluate', 'gemini', 'upstream_error', 0, 0, now() - interval '30 minutes')`,
      [u]
    );

    const res = await call('GET', '/v1/admin/metrics/product');
    expect(res.statusCode).toBe(200);
    const m = res.json();

    expect(m.dau).toBe(1);
    expect(m.wau).toBe(1);
    expect(m.mau).toBe(1);
    expect(m.dau_series_30d).toHaveLength(30);
    expect(m.new_users_series_30d).toHaveLength(30);
    expect(m.top_users_7d).toHaveLength(1);
    expect(m.top_users_7d[0]).toMatchObject({
      user_id: u,
      email: 'metrics@example.com',
      ai_requests: 2,
      searches: 1,
      applies: 1,
      events: 3,
    });
    expect(m.funnel_7d).toMatchObject({
      signups: 1,
      first_search: 1,
      first_apply: 1,
      first_ai: 1,
    });
    expect(m.ai).toMatchObject({
      requests: 2,
      failed: 1,
      failure_rate: 0.5,
      out_of_credits: 1,
    });
    expect(Array.isArray(m.retention)).toBe(true);

    // Test 60s cache: insert a new user, call again, should still return cached 1 user
    const u2 = await mkUser('new@example.com');
    await mkSession(u2, new Date());
    const cachedRes = await call('GET', '/v1/admin/metrics/product');
    expect(cachedRes.json().dau).toBe(1);
  });
});

describe('Credits bug fix (API-B)', () => {
  it('weights credits correctly for legacy rows and modern rows in admin AI-usage and user activity', async () => {
    const u = await mkUser('credits@example.com');

    // Legacy row: credits_q IS NULL, feature = ai_evaluate (weight 0.5), status = ok
    await pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, credits, credits_q, status, created_at)
       VALUES (gen_random_uuid(), $1, 'ai_evaluate', 'gemini', 1, NULL, 'ok', now() - interval '2 days')`,
      [u]
    );

    // Legacy row: credits_q IS NULL, feature = ai_tailor (weight 1.0), status = ok
    await pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, credits, credits_q, status, created_at)
       VALUES (gen_random_uuid(), $1, 'ai_tailor', 'gemini', 1, NULL, 'ok', now() - interval '1 day')`,
      [u]
    );

    // Failed row: status = upstream_error -> credits should be 0
    await pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, credits, credits_q, status, created_at)
       VALUES (gen_random_uuid(), $1, 'ai_evaluate', 'gemini', 0, 0, 'upstream_error', now() - interval '12 hours')`,
      [u]
    );

    // Modern row: credits_q = 2 (2 / 4 = 0.5 credits)
    await pool.query(
      `INSERT INTO ai_requests (id, user_id, feature, model, credits, credits_q, status, created_at)
       VALUES (gen_random_uuid(), $1, 'ai_evaluate', 'gemini', 1, 2, 'ok', now() - interval '1 hour')`,
      [u]
    );

    // Verify /v1/admin/ai-usage
    const res = await call('GET', '/v1/admin/ai-usage?group=user');
    expect(res.statusCode).toBe(200);
    const userRow = res.json().groups.find((g: any) => g.group === 'credits@example.com');
    expect(userRow).toBeTruthy();
    expect(userRow.requests).toBe(4);
    expect(userRow.ok).toBe(3);
    expect(userRow.failed).toBe(1);
    // 0.5 (legacy evaluate) + 1.0 (legacy tailor) + 0 (failed) + 0.5 (modern evaluate) = 2.0 credits!
    expect(userRow.credits).toBe(2.0);

    // Verify user activity timeline /v1/admin/users/:id/activity
    const actRes = await call('GET', `/v1/admin/users/${u}/activity?types=ai`);
    expect(actRes.statusCode).toBe(200);
    const items = actRes.json().items;
    expect(items).toHaveLength(4);

    // Verify each activity item has actual weighted credits
    const tailorItem = items.find((it: any) => it.title === 'AI request: ai_tailor');
    expect(tailorItem.meta.credits).toBe(1.0);

    const okEvaluateItems = items.filter((it: any) => it.title === 'AI request: ai_evaluate' && it.meta.ok);
    for (const item of okEvaluateItems) {
      expect(item.meta.credits).toBe(0.5);
    }

    const failedItem = items.find((it: any) => !it.meta.ok);
    expect(failedItem.meta.credits).toBe(0);
  });
});

describe('Extended growth, unsigned DAU & invite attribution', () => {
  beforeEach(async () => {
    _resetMetricsCache();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS product_events (
        id bigserial primary key,
        at timestamptz not null default now(),
        user_id uuid null references users(id) on delete set null,
        name text not null,
        props jsonb not null default '{}',
        route text null,
        status int null
      );
      ALTER TABLE product_events
        ADD COLUMN IF NOT EXISTS visitor_id uuid,
        ADD COLUMN IF NOT EXISTS country text,
        ADD COLUMN IF NOT EXISTS region text,
        ADD COLUMN IF NOT EXISTS city text;
      TRUNCATE users, sessions, subscriptions, invoices, referral_links, referral_redemptions, product_events CASCADE;
    `);
  });

  it('tracks engaged unsigned DAU without double-counting signed-in users or single-hit bots, plus conversions & invite sources', async () => {
    const paidUser = await mkUser('paid@example.com', new Date(Date.now() - 2 * 86400_000));
    const directInviteUser = await mkUser('reddit-invite@example.com', new Date());
    await pool.query(`UPDATE users SET signup_source = 'direct', signup_landing = '/invite/red123', sign_in_method = 'google' WHERE id = $1`, [directInviteUser]);
    await mkSession(paidUser, new Date());

    // Paid subscription for paidUser
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_start, current_period_end, created_at)
       VALUES ($1, 'razorpay', 'sub_test_1', 'pro', 'active', 'month', 'INR', 499, now() - interval '1 day', now() + interval '29 days', now() - interval '1 day')`,
      [paidUser]
    );

    // Admin invite link redeemed by directInviteUser
    const { rows: linkRows } = await pool.query(
      `INSERT INTO referral_links (code, note, plan, days, kind) VALUES ('red123', 'Reddit developersindia post', 'pro', 7, 'admin') RETURNING id`
    );
    await pool.query(
      `INSERT INTO referral_redemptions (link_id, user_id, redeemed_at) VALUES ($1, $2, now())`,
      [linkRows[0].id, directInviteUser]
    );

    const botVid = crypto.randomUUID();
    const engagedUnsignedVid = crypto.randomUUID();
    const convertedVid = crypto.randomUUID();

    // Bot: single passive visit
    await pool.query(
      `INSERT INTO product_events (visitor_id, name, country, at) VALUES ($1, 'visit', 'SG', now() - interval '1 hour')`,
      [botVid]
    );
    // Engaged unsigned visitor: visit + search
    await pool.query(
      `INSERT INTO product_events (visitor_id, name, country, at) VALUES
       ($1, 'visit', 'IN', now() - interval '2 hours'),
       ($1, 'search', 'IN', now() - interval '90 minutes')`,
      [engagedUnsignedVid]
    );
    // Visitor who later signed in today (has user_id on search -> excluded from unsigned DAU)
    await pool.query(
      `INSERT INTO product_events (visitor_id, user_id, name, country, at) VALUES
       ($1, NULL, 'visit', 'IN', now() - interval '3 hours'),
       ($1, $2, 'search', 'IN', now() - interval '2 hours')`,
      [convertedVid, paidUser]
    );

    const mRes = await call('GET', '/v1/admin/metrics/product');
    expect(mRes.statusCode).toBe(200);
    const m = mRes.json();

    expect(m.dau).toBe(1); // paidUser
    expect(m.unsigned.raw_dau).toBe(2); // botVid + engagedUnsignedVid (convertedVid has user_id IS NOT NULL)
    expect(m.unsigned.dau).toBe(1); // engagedUnsignedVid only
    expect(m.unsigned_series_30d).toHaveLength(30);
    expect(m.conversions_series_30d).toHaveLength(30);
    expect(m.conversions).toMatchObject({
      total_users: 2,
      ever_paid: 1,
      paying_now: 1,
      mrr_inr: 499,
      paid_30d: 1,
      signup_to_paid_pct: 50,
      engaged_visitors_7d: 2, // engagedUnsignedVid + convertedVid
      referral_redemptions_7d: 1,
      referral_redemptions_30d: 1,
    });

    const vRes = await call('GET', '/v1/admin/visitors?days=30');
    expect(vRes.statusCode).toBe(200);
    const v = vRes.json();
    expect(v.visitors.today).toBe(3);
    expect(v.engaged_visitors.today).toBe(2);
    expect(v.conversion_funnel).toMatchObject({ engaged: 2, apply_click: 0, paid: 1 });
    expect(v.by_country.find((c: any) => c.country === 'SG')).toMatchObject({ visitors: 1, engaged: 0 });
    expect(v.by_country.find((c: any) => c.country === 'IN')).toMatchObject({ visitors: 2, engaged: 2 });
    expect(v.by_effective_source.find((s: any) => s.channel === 'invite: Reddit developersindia post')).toMatchObject({ signups: 1 });
    expect(v.by_landing.find((l: any) => l.landing === '/invite/red123')).toMatchObject({ signups: 1 });
    expect(v.by_method.find((x: any) => x.method === 'google')).toMatchObject({ signups: 1 });
  });
});
