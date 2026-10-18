import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { billingRoutes, cancelAllForUser, getSubscription, reconcileSubscriptions } from '../src/saas/billing';
import { http } from '../src/saas/razorpay';

// Billing is tested on its own: the session layer is replaced by a header.
vi.mock('../src/saas/session', () => ({
  requireUser: async (request: any) => {
    const id = request.headers['x-test-user'];
    if (!id) throw Object.assign(new Error('Sign in first.'), { statusCode: 401 });
    return { id, email: 'test@example.com' };
  },
  getSessionPayload: async (id: string) => ({
    subscription: await (await import('../src/saas/billing')).getSubscription(id),
  }),
}));

process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
process.env.RAZORPAY_KEY_SECRET = 'key-secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'webhook-secret';
process.env.RAZORPAY_PLAN_PRO_INR_MONTH = 'plan_month';
process.env.RAZORPAY_PLAN_PRO_INR_QUARTER = 'plan_quarter';

const app = Fastify();
app.register(billingRoutes);

const hmac = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

let userId: string;
let calls: { method: string; path: string; body: any }[];
let subCounter = 0;

// The Razorpay plans charge the price plus 18% GST, in paise: 299 → 35282, 799 → 94282.
const PLAN_PAISE: Record<string, number> = { plan_month: 35282, plan_quarter: 94282 };

/** A fake Razorpay: GET /subscriptions/:id answers `status` (merged with `extra`). */
function mockRazorpay(status = 'active', extra: Record<string, unknown> = {}) {
  http.fetch = vi.fn(async (url: any, init: any) => {
    const path = String(url).replace('https://api.razorpay.com/v1', '');
    const id = path.split('/')[2];
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
    expect(init.headers.authorization).toBe(`Basic ${Buffer.from('rzp_test_key:key-secret').toString('base64')}`);
    if (init.method === 'POST' && path === '/subscriptions') {
      return Response.json({ id: `sub_${++subCounter}`, status: 'created', current_start: null, current_end: null });
    }
    if (path.startsWith('/plans/')) return Response.json({ id, item: { amount: PLAN_PAISE[id] } });
    if (path.startsWith('/invoices/')) return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    if (init.method === 'GET') return Response.json({ id, status, current_start: now(), current_end: now() + 30 * 86400, ...extra });
    return Response.json({ ok: true });
  }) as any;
}
const created = () => calls.filter((c) => c.method === 'POST' && c.path === '/subscriptions');

beforeAll(async () => {
  await app.ready();
  config.cronToken = 'cron-secret';
});

beforeEach(async () => {
  await pool.query('TRUNCATE subscriptions, invoices, webhook_events, users CASCADE');
  const keys = await redis.keys('ratelimit:billing-*');
  if (keys.length) await redis.del(...keys);
  userId = (await pool.query(`INSERT INTO users (email) VALUES ('test@example.com') RETURNING id`)).rows[0].id;
  calls = [];
  mockRazorpay();
});

const post = (url: string, payload: unknown = {}, user: string | null = userId) =>
  app.inject({ method: 'POST', url, payload: payload as any, headers: user ? { 'x-test-user': user } : {} });

async function checkout(): Promise<string> {
  const res = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
  expect(res.statusCode).toBe(200);
  return res.json().orderId;
}

const confirmBody = (orderId: string, paymentId = 'pay_1') => ({
  orderId, paymentId, signature: hmac('key-secret', `${paymentId}|${orderId}`),
});

function webhook(event: string, entity: Record<string, unknown>, opts: { id?: string; payment?: any; signature?: string; invoice?: any } = {}) {
  const body = JSON.stringify({
    event,
    payload: {
      subscription: { entity },
      ...(opts.payment ? { payment: { entity: opts.payment } } : {}),
      ...(opts.invoice ? { invoice: { entity: opts.invoice } } : {}),
    },
  });
  return app.inject({
    method: 'POST',
    url: '/v1/billing/webhooks/razorpay',
    payload: body,
    headers: {
      'content-type': 'application/json',
      'x-razorpay-event-id': opts.id ?? `evt_${Math.random()}`,
      'x-razorpay-signature': opts.signature ?? hmac('webhook-secret', body),
    },
  });
}

describe('billing', () => {
  it('needs a session', async () => {
    expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' }, null)).statusCode).toBe(401);
  });

  it('checkout creates a subscription row from the server price, and reuses it while unpaid', async () => {
    const res = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
    expect(res.json()).toEqual({ provider: 'razorpay', orderId: 'sub_' + subCounter, keyId: 'rzp_test_key', amount: 299, currency: 'INR' });
    expect(created()).toHaveLength(1);
    const body = created()[0].body;
    expect(body).toMatchObject({ plan_id: 'plan_month', total_count: 120, notes: { user_id: userId } });
    expect(body.expire_by - now()).toBeGreaterThan(29 * 60);
    expect(body.expire_by - now()).toBeLessThanOrEqual(30 * 60);
    const { rows } = await pool.query('SELECT * FROM subscriptions');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: userId, status: 'created', amount: 299, provider: 'razorpay' });
    expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'none' });

    mockRazorpay('created');
    const again = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
    expect(again.json().orderId).toBe(res.json().orderId);
    expect(created()).toHaveLength(1);

    // Paid in another tab, webhook not here yet: not handed out again, and no second subscription.
    mockRazorpay('authenticated');
    const paid = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
    expect(paid.statusCode).toBe(409);
    expect(created()).toHaveLength(1);

    // Expired unpaid at Razorpay: closed here, and a new one is created.
    mockRazorpay('expired');
    const fresh = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json().orderId).not.toBe(res.json().orderId);
    expect((await pool.query('SELECT status FROM subscriptions ORDER BY created_at')).rows.map((r) => r.status)).toEqual(['canceled', 'created']);
  });

  it('answers 503 when the plan amount is not the price plus GST, or the webhook secret is missing', async () => {
    const saved = config.priceInrMonthly;
    config.priceInrMonthly = 349; // the plan charges 35282 paise, for 299
    try {
      const res = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toMatch(/Payments are not available right now/);
    } finally {
      config.priceInrMonthly = saved;
    }
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    try {
      expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' })).statusCode).toBe(503);
    } finally {
      process.env.RAZORPAY_WEBHOOK_SECRET = 'webhook-secret';
    }
    expect(created()).toHaveLength(0);
    expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' })).statusCode).toBe(200);
  });

  it('sells a 3-month plan at the configured price; yearly is no longer sold', async () => {
    const res = await post('/v1/billing/checkout', { interval: 'quarter', currency: 'INR' });
    expect(res.json()).toMatchObject({ amount: 799, currency: 'INR' });
    expect(created()[0].body).toMatchObject({ plan_id: 'plan_quarter', total_count: 40 });
    expect((await pool.query('SELECT interval, amount FROM subscriptions')).rows).toEqual([{ interval: 'quarter', amount: 799 }]);
    expect((await post('/v1/billing/checkout', { interval: 'year', currency: 'INR' })).json().code).toBe('invalid_input');

    const plans = await app.inject({ method: 'GET', url: '/v1/billing/plans' });
    expect(plans.json()).toEqual({ plans: [
      { interval: 'month', currency: 'INR', amount: 299 },
      { interval: 'quarter', currency: 'INR', amount: 799 },
    ],
    allowances: {
      free: { evaluate: 30, draft: 3, answer: 10, resume_import: 2 },
      pro: { evaluate: 600, draft: 60, answer: 500, resume_import: 10 },
    },
    free_credits: 45 }); // the sum of Free's allowances, for web builds before allowances
    const saved = config.priceInrQuarterly;
    config.priceInrQuarterly = 849;
    delete process.env.RAZORPAY_PLAN_PRO_INR_MONTH;
    try {
      // Only plans with a Razorpay plan id are listed, at the configured price.
      expect((await app.inject({ method: 'GET', url: '/v1/billing/plans' })).json().plans).toEqual([{ interval: 'quarter', currency: 'INR', amount: 849 }]);
    } finally {
      config.priceInrQuarterly = saved;
      process.env.RAZORPAY_PLAN_PRO_INR_MONTH = 'plan_month';
    }
  });

  it('a legacy yearly subscription stays Pro until its period ends', async () => {
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, current_period_end, cancel_at_period_end)
       VALUES ($1, 'razorpay', 'sub_y', 'pro', 'canceled', 'year', 'INR', 2990, now() + interval '100 days', TRUE)`,
      [userId]
    );
    expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', interval: 'year' });
    await pool.query(`UPDATE subscriptions SET current_period_end = now() - interval '1 day'`);
    expect((await getSubscription(userId)).plan).toBe('free');
  });

  it('rejects bad input and answers 501 for USD', async () => {
    expect((await post('/v1/billing/checkout', { interval: 'week', currency: 'INR' })).json().code).toBe('invalid_input');
    expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'USD' })).statusCode).toBe(501);
  });

  it('confirm rejects a bad signature and accepts a good one, idempotently', async () => {
    const orderId = await checkout();
    const bad = await post('/v1/billing/confirm', { ...confirmBody(orderId), signature: 'ab'.repeat(32) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('bad_signature');
    expect((await getSubscription(userId)).plan).toBe('free');

    const ok = await post('/v1/billing/confirm', confirmBody(orderId));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().subscription).toMatchObject({ plan: 'pro', status: 'active', interval: 'month', currency: 'INR', provider: 'razorpay' });

    const again = await post('/v1/billing/confirm', confirmBody(orderId));
    expect(again.statusCode).toBe(200);
    expect(again.json().subscription.plan).toBe('pro');

    expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' })).statusCode).toBe(409);
  });

  it("confirm rejects another user's order", async () => {
    const orderId = await checkout();
    const other = (await pool.query(`INSERT INTO users (email) VALUES ('other@example.com') RETURNING id`)).rows[0].id;
    expect((await post('/v1/billing/confirm', confirmBody(orderId), other)).statusCode).toBe(404);
  });

  it('webhook rejects a bad signature', async () => {
    const orderId = await checkout();
    const res = await webhook('subscription.activated', { id: orderId }, { signature: 'ab'.repeat(32) });
    expect(res.statusCode).toBe(400);
    expect((await pool.query('SELECT count(*)::int AS n FROM webhook_events')).rows[0].n).toBe(0);
  });

  it('activated grants Pro; a duplicate event is a no-op', async () => {
    const orderId = await checkout();
    const end = now() + 30 * 86400;
    expect((await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: end }, { id: 'evt_1' })).statusCode).toBe(200);
    expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', status: 'active', currentPeriodEnd: new Date(end * 1000).toISOString() });

    await pool.query(`UPDATE subscriptions SET status = 'past_due'`);
    expect((await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: end }, { id: 'evt_1' })).statusCode).toBe(200);
    expect((await getSubscription(userId)).status).toBe('past_due');
  });

  it('charged extends the period and records an invoice once, with its Razorpay link', async () => {
    const orderId = await checkout();
    await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: now() + 86400 });
    const end = now() + 31 * 86400;
    const payment = { id: 'pay_9', invoice_id: 'inv_9', amount: 35282, currency: 'INR', created_at: now() };
    const charged = () => webhook('subscription.charged', { id: orderId, current_start: now(), current_end: end }, { payment });
    expect((await charged()).statusCode).toBe(200);
    await charged(); // a new event id for the same payment must not duplicate the invoice

    expect((await getSubscription(userId)).currentPeriodEnd).toBe(new Date(end * 1000).toISOString());
    const list = () => app.inject({ method: 'GET', url: '/v1/billing/invoices', headers: { 'x-test-user': userId } });
    await vi.waitFor(async () => expect((await list()).json()).toEqual([
      { id: 'inv_9', date: new Date(payment.created_at * 1000).toISOString(), amount: 352.82, currency: 'INR', status: 'paid', url: 'https://rzp.io/i/inv_9' },
    ]));
    expect(calls.filter((c) => c.path === '/invoices/inv_9')).toHaveLength(1);

    // invoice.paid carries the link too.
    await webhook('invoice.paid', { id: orderId }, { invoice: { id: 'inv_9', short_url: 'https://rzp.io/i/other' } });
    expect((await list()).json()[0].url).toBe('https://rzp.io/i/other');
  });

  it('halted → past_due, Pro only through the grace period', async () => {
    const orderId = await checkout();
    await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: now() + 86400 });
    await webhook('subscription.halted', { id: orderId });
    expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', status: 'past_due' });
    await pool.query(`UPDATE subscriptions SET current_period_end = now() - interval '4 days'`);
    expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'past_due' });
  });

  it('halted carrying a future current_end does not stretch the grace period (webhook or reconcile)', async () => {
    const orderId = await checkout();
    const end = now() + 86400;
    await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: end });
    await webhook('subscription.halted', { id: orderId, current_start: now(), current_end: now() + 30 * 86400 });
    expect(await getSubscription(userId)).toMatchObject({ status: 'past_due', currentPeriodEnd: new Date(end * 1000).toISOString() });

    mockRazorpay('halted', { current_end: now() + 60 * 86400 });
    await reconcileSubscriptions();
    expect((await getSubscription(userId)).currentPeriodEnd).toBe(new Date(end * 1000).toISOString());
  });

  it('paused → past_due, resumed → active', async () => {
    const orderId = await checkout();
    await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: now() + 86400 });
    await webhook('subscription.paused', { id: orderId });
    expect((await getSubscription(userId)).status).toBe('past_due');
    const end = now() + 30 * 86400;
    await webhook('subscription.resumed', { id: orderId, current_start: now(), current_end: end });
    expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', status: 'active', currentPeriodEnd: new Date(end * 1000).toISOString() });
  });

  it('cancel at period end keeps Pro until then; a new checkout only after it', async () => {
    const orderId = await checkout();
    await post('/v1/billing/confirm', confirmBody(orderId));

    const cancelled = await post('/v1/billing/subscription/cancel');
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().subscription).toMatchObject({ plan: 'pro', cancelAtPeriodEnd: true });
    expect(calls.at(-1)).toEqual({ method: 'POST', path: `/subscriptions/${orderId}/cancel`, body: { cancel_at_cycle_end: 1 } });
    expect((await post('/v1/billing/subscription/cancel')).json().code).toBe('no_subscription');
    // There is no resume: Razorpay cannot undo a cancellation.
    expect((await post('/v1/billing/subscription/resume')).statusCode).toBe(404);

    expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' })).statusCode).toBe(409);
    // The period ends before subscription.cancelled arrives: Free, and free to subscribe again.
    await pool.query(`UPDATE subscriptions SET current_period_end = now() - interval '1 minute'`);
    expect((await getSubscription(userId)).plan).toBe('free');
    const again = await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' });
    expect(again.statusCode).toBe(200);

    // The new one activating closes the old row without asking Razorpay to cancel it twice.
    calls = [];
    await webhook('subscription.activated', { id: again.json().orderId, current_start: now(), current_end: now() + 30 * 86400 });
    await vi.waitFor(async () =>
      expect((await pool.query(`SELECT status FROM subscriptions WHERE provider_subscription_id = $1`, [orderId])).rows[0].status).toBe('canceled')
    );
    expect(calls.filter((c) => c.path.endsWith('/cancel'))).toEqual([]);
    expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', status: 'active', cancelAtPeriodEnd: false });
  });

  it('cancelling a past_due subscription ends it now and allows a new checkout', async () => {
    const orderId = await checkout();
    await post('/v1/billing/confirm', confirmBody(orderId));
    await webhook('subscription.halted', { id: orderId });
    const res = await post('/v1/billing/subscription/cancel');
    expect(res.statusCode).toBe(200);
    expect(calls.at(-1)).toEqual({ method: 'POST', path: `/subscriptions/${orderId}/cancel`, body: { cancel_at_cycle_end: 0 } });
    expect(res.json().subscription).toMatchObject({ plan: 'free', status: 'canceled', cancelAtPeriodEnd: false });
    expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' })).statusCode).toBe(200);
  });

  it('rate-limits confirm and cancel per user', async () => {
    for (let i = 0; i < 10; i++) expect((await post('/v1/billing/subscription/cancel')).statusCode).toBe(400);
    expect((await post('/v1/billing/subscription/cancel')).statusCode).toBe(429);
    expect((await post('/v1/billing/confirm', confirmBody('sub_x'))).statusCode).toBe(429);
  });

  it('maps a provider failure to 502', async () => {
    const orderId = await checkout();
    await post('/v1/billing/confirm', confirmBody(orderId));
    http.fetch = vi.fn(async () => new Response('down', { status: 500 })) as any;
    const res = await post('/v1/billing/subscription/cancel');
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe('upstream');
  });

  describe('edge cases', () => {
    const rawWebhook = (payload: object) => {
      const body = JSON.stringify(payload);
      return app.inject({
        method: 'POST', url: '/v1/billing/webhooks/razorpay', payload: body,
        headers: { 'content-type': 'application/json', 'x-razorpay-event-id': `evt_${Math.random()}`, 'x-razorpay-signature': hmac('webhook-secret', body) },
      });
    };

    it('authenticated is pending, not Pro: by webhook, confirm and reconcile', async () => {
      const orderId = await checkout();
      expect((await webhook('subscription.authenticated', { id: orderId, current_start: now(), current_end: now() + 86400 })).statusCode).toBe(200);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'none' });

      mockRazorpay('authenticated');
      expect((await post('/v1/billing/confirm', confirmBody(orderId))).json().subscription.plan).toBe('free');
      await reconcileSubscriptions();
      expect((await pool.query('SELECT status FROM subscriptions')).rows[0].status).toBe('created');

      await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: now() + 86400 });
      expect((await getSubscription(userId)).plan).toBe('pro');
    });

    it('a second subscription activating cancels the first', async () => {
      const first = await checkout();
      // A second checkout opened before the first was paid (another tab, the other interval).
      const second = (await post('/v1/billing/checkout', { interval: 'quarter', currency: 'INR' })).json().orderId;
      await post('/v1/billing/confirm', confirmBody(first));
      await webhook('subscription.activated', { id: second, current_start: now(), current_end: now() + 91 * 86400 });

      await vi.waitFor(async () => {
        const rows = (await pool.query('SELECT provider_subscription_id AS id, status FROM subscriptions ORDER BY created_at')).rows;
        expect(rows).toEqual([{ id: first, status: 'canceled' }, { id: second, status: 'active' }]);
      });
      expect(calls).toContainEqual({ method: 'POST', path: `/subscriptions/${first}/cancel`, body: { cancel_at_cycle_end: 0 } });
      expect((await getSubscription(userId)).interval).toBe('quarter');
    });

    it('blocks a new checkout while a past_due subscription is still live', async () => {
      const orderId = await checkout();
      await post('/v1/billing/confirm', confirmBody(orderId));
      await webhook('subscription.halted', { id: orderId });
      await pool.query(`UPDATE subscriptions SET current_period_end = now() - interval '10 days'`);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'past_due', pastDue: true });
      const res = await post('/v1/billing/checkout', { interval: 'quarter', currency: 'INR' });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('already_subscribed');
    });

    it('a full refund downgrades now and stops the subscription; a partial one does not', async () => {
      const orderId = await checkout();
      await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: now() + 30 * 86400 });
      const payment = { id: 'pay_r', invoice_id: 'inv_r', amount: 35282, currency: 'INR', created_at: now() };
      await webhook('subscription.charged', { id: orderId, current_start: now(), current_end: now() + 30 * 86400 }, { payment });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', pastDue: false });

      const refund = (amount_refunded: number) => rawWebhook({
        event: 'refund.processed',
        payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_r', amount: amount_refunded } }, payment: { entity: { ...payment, amount_refunded } } },
      });
      expect((await refund(10000)).statusCode).toBe(200);
      expect((await getSubscription(userId)).plan).toBe('pro');

      expect((await refund(35282)).statusCode).toBe(200);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'canceled' });
      expect((await pool.query('SELECT status FROM invoices')).rows).toEqual([{ status: 'refunded' }]);
      await vi.waitFor(() =>
        expect(calls).toContainEqual({ method: 'POST', path: `/subscriptions/${orderId}/cancel`, body: { cancel_at_cycle_end: 0 } })
      );

      // Razorpay's own events for that cancel arrive late: the user stays Free.
      await webhook('subscription.cancelled', { id: orderId, current_start: now(), current_end: now() + 30 * 86400 });
      await webhook('subscription.activated', { id: orderId, current_start: now(), current_end: now() + 30 * 86400 });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'canceled', cancelAtPeriodEnd: false });
    });
  });

  describe('reconcile', () => {
    const remote = mockRazorpay;

    it('skips checkouts abandoned over two days ago, and reads checkouts after paying rows', async () => {
      const paid = await checkout();
      await post('/v1/billing/confirm', confirmBody(paid));
      await pool.query(
        `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, created_at, updated_at)
         VALUES ($1, 'razorpay', 'sub_old', 'pro', 'created', 'month', 'INR', 299, now() - interval '3 days', now() - interval '3 days'),
                ($1, 'razorpay', 'sub_new', 'pro', 'created', 'month', 'INR', 299, now(), now() - interval '5 days')`,
        [userId]
      );
      remote('created');
      calls = [];
      expect(await reconcileSubscriptions()).toMatchObject({ checked: 2 });
      expect(calls.map((c) => c.path)).toEqual([`/subscriptions/${paid}`, '/subscriptions/sub_new']);

      remote('expired');
      await reconcileSubscriptions();
      expect((await pool.query(`SELECT status FROM subscriptions WHERE provider_subscription_id = 'sub_new'`)).rows[0].status).toBe('canceled');
    });

    it('grants Pro to a payer whose activation webhook never arrived, once', async () => {
      const orderId = await checkout();                       // row stuck in 'created'
      expect((await getSubscription(userId)).plan).toBe('free');
      remote('active');

      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 1, failed: 0 });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', status: 'active' });
      const after = (await pool.query('SELECT updated_at FROM subscriptions')).rows[0].updated_at;

      // Idempotent: the same remote state is not written again.
      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 0, failed: 0 });
      expect((await pool.query('SELECT updated_at FROM subscriptions')).rows[0].updated_at).toEqual(after);
      expect(calls.at(-1)).toMatchObject({ method: 'GET', path: `/subscriptions/${orderId}` });
    });

    it('takes Pro away when the provider says the subscription ended', async () => {
      const orderId = await checkout();
      await post('/v1/billing/confirm', confirmBody(orderId));
      expect((await getSubscription(userId)).plan).toBe('pro');
      remote('cancelled', { current_end: Math.floor(Date.now() / 1000) - 86400 });

      expect(await reconcileSubscriptions()).toMatchObject({ updated: 1, failed: 0 });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'canceled', cancelAtPeriodEnd: true });
      // A canceled row is settled: later runs do not re-check it.
      expect(await reconcileSubscriptions()).toMatchObject({ checked: 0 });
    });

    it('leaves a row alone when Razorpay is down or answers something unknown', async () => {
      const orderId = await checkout();
      await post('/v1/billing/confirm', confirmBody(orderId));
      http.fetch = vi.fn(async () => new Response('down', { status: 500 })) as any;
      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 0, failed: 1 });
      expect((await getSubscription(userId)).status).toBe('active');

      remote('martian');
      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 0, failed: 1 });
      expect((await getSubscription(userId)).status).toBe('active');
    });

    it('cancels a deleted account\'s subscription the provider would not take', async () => {
      const orderId = await checkout();
      await post('/v1/billing/confirm', confirmBody(orderId));
      // What DELETE /v1/account leaves behind when Razorpay is unreachable:
      // user gone, row still live (ON DELETE SET NULL).
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);
      calls = [];

      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 1, failed: 0 });
      expect(calls).toEqual([
        { method: 'POST', path: `/subscriptions/${orderId}/cancel`, body: { cancel_at_cycle_end: 0 } },
      ]);
      expect((await pool.query('SELECT status FROM subscriptions')).rows).toEqual([{ status: 'canceled' }]);
    });

    it('closes a deleted account\'s unpaid checkout the provider refuses to cancel', async () => {
      await checkout();                                       // row stays in 'created'
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);
      http.fetch = vi.fn(async () => new Response('cannot cancel', { status: 400 })) as any;

      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 1, failed: 0 });
      expect((await pool.query('SELECT status FROM subscriptions')).rows).toEqual([{ status: 'canceled' }]);
    });

    it('retries a deleted account\'s subscription while the provider is down', async () => {
      const orderId = await checkout();
      await post('/v1/billing/confirm', confirmBody(orderId));
      await pool.query('DELETE FROM users WHERE id = $1', [userId]);
      http.fetch = vi.fn(async () => new Response('down', { status: 500 })) as any;

      expect(await reconcileSubscriptions()).toEqual({ checked: 1, updated: 0, failed: 1 });
      expect((await pool.query('SELECT status FROM subscriptions')).rows).toEqual([{ status: 'active' }]);
    });

    it('is reachable for cron with the token only', async () => {
      await checkout();
      remote('active');
      const call = (headers: Record<string, string>) =>
        app.inject({ method: 'POST', url: '/v1/billing/reconcile', headers });

      expect((await call({})).statusCode).toBe(404);
      expect((await call({ 'x-cron-token': 'wrong' })).statusCode).toBe(404);
      const ok = await call({ 'x-cron-token': 'cron-secret' });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ checked: 1, updated: 1, failed: 0 });
    });
  });

  it('cancelAllForUser ends access now', async () => {
    const orderId = await checkout();
    await post('/v1/billing/confirm', confirmBody(orderId));
    await cancelAllForUser(userId);
    expect(calls.at(-1)).toMatchObject({ path: `/subscriptions/${orderId}/cancel`, body: { cancel_at_cycle_end: 0 } });
    expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'canceled' });
  });
});
