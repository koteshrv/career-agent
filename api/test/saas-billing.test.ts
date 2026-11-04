import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { pool } from '../src/db';
import { redis } from '../src/redis';
import { billingRoutes, cancelAllForUser, getSubscription, reconcileSubscriptions } from '../src/saas/billing';
import { http } from '../src/saas/razorpay';
import { pricingRoutes } from '../src/saas/pricing';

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
process.env.RAZORPAY_PLAN_BASIC_INR_MONTH = 'plan_basic';

const app = Fastify();
app.register(billingRoutes);
app.register(pricingRoutes);

const hmac = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest('hex');
const now = () => Math.floor(Date.now() / 1000);

let userId: string;
let calls: { method: string; path: string; body: any }[];
let subCounter = 0;
/** GET /payments/:id answers these (a one-time order's payment). */
let payments: Record<string, Record<string, unknown>>;

// The Razorpay plans charge the price as is (no GST), in paise: 299 → 29900, 799 → 79900.
const PLAN_PAISE: Record<string, number> = { plan_month: 29900, plan_quarter: 79900, plan_basic: 14900 };

/** A fake Razorpay: GET /subscriptions/:id answers `status` (merged with `extra`). */
function mockRazorpay(status = 'active', extra: Record<string, unknown> = {}) {
  // One timestamp per mock: two reconcile runs straddling a second boundary must see the same remote state.
  const t0 = now();
  http.fetch = vi.fn(async (url: any, init: any) => {
    const path = String(url).replace('https://api.razorpay.com/v1', '');
    const id = path.split('/')[2];
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
    expect(init.headers.authorization).toBe(`Basic ${Buffer.from('rzp_test_key:key-secret').toString('base64')}`);
    if (init.method === 'POST' && path === '/subscriptions') {
      return Response.json({ id: `sub_${++subCounter}`, status: 'created', current_start: null, current_end: null });
    }
    if (init.method === 'POST' && path === '/orders') return Response.json({ id: `order_${++subCounter}`, status: 'created' });
    if (path.startsWith('/payments/')) return payments[id] ? Response.json(payments[id]) : new Response('not found', { status: 404 });
    if (path.startsWith('/plans/')) return Response.json({ id, item: { amount: PLAN_PAISE[id] } });
    if (path.startsWith('/invoices/')) return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    if (init.method === 'GET') return Response.json({ id, status, current_start: t0, current_end: t0 + 30 * 86400, ...extra });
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
  payments = {};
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
    expect(res.json()).toEqual({ provider: 'razorpay', orderId: 'sub_' + subCounter, keyId: 'rzp_test_key', amount: 299, currency: 'INR', plan: 'pro', mode: 'subscription' });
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

  it('answers 503 when the plan amount is not exactly the price, or the webhook secret is missing', async () => {
    const saved = config.priceInrMonthly;
    config.priceInrMonthly = 349; // the plan charges 29900 paise, for 299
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
      { plan: 'pro', interval: 'month', currency: 'INR', amount: 299 },
      { plan: 'pro', interval: 'quarter', currency: 'INR', amount: 799 },
      { plan: 'basic', interval: 'month', currency: 'INR', amount: 149 },
    ],
    credits: { free: 10, basic: 400, pro: 1000 },
    weights: { evaluate: 0.5, evaluate_bulk: 2, draft: 0.5, tailor: 1, resume_import: 0.5, answer: 0.25 },
    free_credits: 10 }); // Free's credits again, for older web builds
    const saved = config.priceInrQuarterly;
    config.priceInrQuarterly = 849;
    delete process.env.RAZORPAY_PLAN_PRO_INR_MONTH;
    try {
      // Passes are one-time orders, so no plan id is needed: every priced pass is listed, at the configured price.
      expect((await app.inject({ method: 'GET', url: '/v1/billing/plans' })).json().plans).toEqual([
        { plan: 'pro', interval: 'month', currency: 'INR', amount: 299 }, { plan: 'pro', interval: 'quarter', currency: 'INR', amount: 849 }, { plan: 'basic', interval: 'month', currency: 'INR', amount: 149 },
      ]);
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
    const payment = { id: 'pay_9', invoice_id: 'inv_9', amount: 29900, currency: 'INR', created_at: now() };
    const charged = () => webhook('subscription.charged', { id: orderId, current_start: now(), current_end: end }, { payment });
    expect((await charged()).statusCode).toBe(200);
    await charged(); // a new event id for the same payment must not duplicate the invoice

    expect((await getSubscription(userId)).currentPeriodEnd).toBe(new Date(end * 1000).toISOString());
    const list = () => app.inject({ method: 'GET', url: '/v1/billing/invoices', headers: { 'x-test-user': userId } });
    await vi.waitFor(async () => expect((await list()).json()).toEqual([
      { id: 'inv_9', date: new Date(payment.created_at * 1000).toISOString(), amount: 299, currency: 'INR', status: 'paid', url: 'https://rzp.io/i/inv_9' },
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
      const payment = { id: 'pay_r', invoice_id: 'inv_r', amount: 29900, currency: 'INR', created_at: now() };
      await webhook('subscription.charged', { id: orderId, current_start: now(), current_end: now() + 30 * 86400 }, { payment });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', pastDue: false });

      const refund = (amount_refunded: number) => rawWebhook({
        event: 'refund.processed',
        payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_r', amount: amount_refunded } }, payment: { entity: { ...payment, amount_refunded } } },
      });
      expect((await refund(10000)).statusCode).toBe(200);
      expect((await getSubscription(userId)).plan).toBe('pro');

      expect((await refund(29900)).statusCode).toBe(200);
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

  it('a plan that charges more than the price (the old GST-added 94282) answers 503; price x 100 passes', async () => {
    // Plan amounts are cached per plan id, so each case uses a fresh id.
    const at = async (planId: string, paise: number) => {
      process.env.RAZORPAY_PLAN_PRO_INR_QUARTER = planId;
      PLAN_PAISE[planId] = paise;
      try {
        return (await post('/v1/billing/checkout', { interval: 'quarter', currency: 'INR' })).statusCode;
      } finally {
        process.env.RAZORPAY_PLAN_PRO_INR_QUARTER = 'plan_quarter';
      }
    };
    expect(await at('plan_q_gst', 94282)).toBe(503);
    expect(await at('plan_q_ok', 79900)).toBe(200);
  });

  describe('one-time payments (mode once)', () => {
    const DAY = 86_400_000;
    const onceCheckout = async (interval = 'quarter') => {
      const res = await post('/v1/billing/checkout', { interval, currency: 'INR', mode: 'once' });
      expect(res.statusCode).toBe(200);
      return res.json().orderId as string;
    };
    const orderSig = (orderId: string, paymentId: string) => hmac('key-secret', `${orderId}|${paymentId}`);
    const pay = (orderId: string, paymentId = 'pay_o1', extra: Record<string, unknown> = {}) => {
      payments[paymentId] = { id: paymentId, order_id: orderId, status: 'captured', amount: 79900, currency: 'INR', created_at: now(), ...extra };
      return { orderId, paymentId, signature: orderSig(orderId, paymentId) };
    };
    const rawWebhook = (event: string, payment: Record<string, unknown>, id = `evt_${Math.random()}`) => {
      const body = JSON.stringify({ event, payload: { payment: { entity: payment }, order: { entity: { id: payment.order_id } } } });
      return app.inject({
        method: 'POST', url: '/v1/billing/webhooks/razorpay', payload: body,
        headers: { 'content-type': 'application/json', 'x-razorpay-event-id': id, 'x-razorpay-signature': hmac('webhook-secret', body) },
      });
    };

    it('creates a Razorpay order at price x 100 paise, with the user id in receipt and notes; no plan id needed', async () => {
      delete process.env.RAZORPAY_PLAN_PRO_INR_QUARTER;
      try {
        const res = await post('/v1/billing/checkout', { interval: 'quarter', currency: 'INR', mode: 'once' });
        expect(res.json()).toEqual({ provider: 'razorpay', orderId: 'order_' + subCounter, keyId: 'rzp_test_key', amount: 799, currency: 'INR', plan: 'pro', mode: 'once' });
      } finally {
        process.env.RAZORPAY_PLAN_PRO_INR_QUARTER = 'plan_quarter';
      }
      expect(calls).toEqual([{ method: 'POST', path: '/orders', body: { amount: 79900, currency: 'INR', receipt: userId, notes: { user_id: userId, plan: 'pro', interval: 'quarter' } } }]);
      expect((await pool.query('SELECT status, interval, amount, once FROM subscriptions')).rows)
        .toEqual([{ status: 'created', interval: 'quarter', amount: 799, once: true }]);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'none' });
      expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR', mode: 'later' })).json().code).toBe('invalid_input');
    });

    it('confirm checks the order signature, then grants 3 months once, with no auto-renew and one invoice', async () => {
      const orderId = await onceCheckout();
      const body = pay(orderId);
      // A subscription-style signature (payment_id|order_id) or a garbage one does not verify an order.
      for (const signature of [hmac('key-secret', `pay_o1|${orderId}`), 'ab'.repeat(32)]) {
        const bad = await post('/v1/billing/confirm', { ...body, signature });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().code).toBe('bad_signature');
      }
      expect((await getSubscription(userId)).plan).toBe('free');

      const ok = await post('/v1/billing/confirm', body);
      expect(ok.statusCode).toBe(200);
      const sub = ok.json().subscription;
      expect(sub).toMatchObject({ plan: 'pro', status: 'active', interval: 'quarter', cancelAtPeriodEnd: true, once: true });
      const days = (Date.parse(sub.currentPeriodEnd) - Date.now()) / DAY;
      expect(days).toBeGreaterThan(88);
      expect(days).toBeLessThan(93);
      expect(calls.filter((c) => c.path === '/payments/pay_o1')).toHaveLength(1);

      // Idempotent: confirm again and both webhooks change nothing and add no invoice.
      const end = sub.currentPeriodEnd;
      expect((await post('/v1/billing/confirm', body)).json().subscription.currentPeriodEnd).toBe(end);
      expect((await rawWebhook('payment.captured', payments.pay_o1)).statusCode).toBe(200);
      expect((await rawWebhook('order.paid', payments.pay_o1)).statusCode).toBe(200);
      expect((await getSubscription(userId)).currentPeriodEnd).toBe(end);
      expect((await pool.query('SELECT id, amount, status FROM invoices')).rows).toEqual([{ id: 'pay_o1', amount: '799.00', status: 'paid' }]);

      // While Pro: no new checkout of either kind, and nothing to cancel.
      expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR', mode: 'once' })).statusCode).toBe(409);
      expect((await post('/v1/billing/checkout', { interval: 'month', currency: 'INR' })).statusCode).toBe(409);
      expect((await post('/v1/billing/subscription/cancel')).json().code).toBe('no_subscription');
    });

    it('confirm does not grant a payment that is not captured, or is for less than the price', async () => {
      const orderId = await onceCheckout();
      expect((await post('/v1/billing/confirm', pay(orderId, 'pay_a', { status: 'authorized' }))).json().subscription.plan).toBe('free');
      expect((await post('/v1/billing/confirm', pay(orderId, 'pay_b', { amount: 100 }))).json().subscription.plan).toBe('free');
      expect((await post('/v1/billing/confirm', pay(orderId, 'pay_c', { order_id: 'order_other' }))).json().subscription.plan).toBe('free');
      expect((await pool.query('SELECT count(*)::int AS n FROM invoices')).rows[0].n).toBe(0);
      // The capture webhook grants it later.
      payments.pay_a.status = 'captured';
      await rawWebhook('payment.captured', payments.pay_a);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', once: true });
    });

    it('the webhook grants a payment whose confirm never arrived, once per event id; a mismatched one is not granted', async () => {
      const orderId = await onceCheckout('month');
      pay(orderId, 'pay_w', { amount: 29900 });
      const wrong = { ...payments.pay_w, amount: 100 };
      await rawWebhook('order.paid', wrong);
      expect((await getSubscription(userId)).plan).toBe('free');

      expect((await rawWebhook('order.paid', payments.pay_w, 'evt_once')).statusCode).toBe(200);
      const sub = await getSubscription(userId);
      expect(sub).toMatchObject({ plan: 'pro', interval: 'month', once: true, cancelAtPeriodEnd: true });
      const days = (Date.parse(sub.currentPeriodEnd!) - Date.now()) / DAY;
      expect(days).toBeGreaterThan(27);
      expect(days).toBeLessThan(32);
      await rawWebhook('order.paid', payments.pay_w, 'evt_once');
      expect((await pool.query('SELECT count(*)::int AS n FROM invoices')).rows[0].n).toBe(1);
      // A subscription's own payment.captured (its order matches no once row) is left alone.
      expect((await rawWebhook('payment.captured', { id: 'pay_s', order_id: 'order_sub', status: 'captured', amount: 29900, currency: 'INR' })).statusCode).toBe(200);
      expect((await pool.query('SELECT count(*)::int AS n FROM invoices')).rows[0].n).toBe(1);
    });

    it('ends at period end: Free again, never renewed or reconciled, and a new checkout is allowed', async () => {
      const orderId = await onceCheckout();
      await post('/v1/billing/confirm', pay(orderId));
      expect((await getSubscription(userId)).plan).toBe('pro');
      await pool.query(`UPDATE subscriptions SET current_period_end = now() - interval '1 minute'`);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', once: true });

      calls = [];
      expect(await reconcileSubscriptions()).toEqual({ checked: 0, updated: 0, failed: 0 });
      expect(calls).toEqual([]);
      expect((await post('/v1/billing/checkout', { interval: 'quarter', currency: 'INR', mode: 'once' })).statusCode).toBe(200);
      // A recurring checkout too; the paid-for, ended one-time row is closed without a provider call.
      const subId = await checkout();
      await post('/v1/billing/confirm', confirmBody(subId));
      expect(calls.some((c) => c.path.startsWith(`/subscriptions/${orderId}`))).toBe(false);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', once: false });
    });

    it('a full refund ends Pro now, with no provider cancel', async () => {
      const orderId = await onceCheckout();
      await post('/v1/billing/confirm', pay(orderId));
      const body = JSON.stringify({ event: 'refund.processed', payload: { payment: { entity: { ...payments.pay_o1, invoice_id: null, amount_refunded: 79900 } } } });
      const res = await app.inject({
        method: 'POST', url: '/v1/billing/webhooks/razorpay', payload: body,
        headers: { 'content-type': 'application/json', 'x-razorpay-event-id': 'evt_rf', 'x-razorpay-signature': hmac('webhook-secret', body) },
      });
      expect(res.statusCode).toBe(200);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'canceled' });
      expect((await pool.query('SELECT status FROM invoices')).rows).toEqual([{ status: 'refunded' }]);
      await new Promise((r) => setTimeout(r, 50));
      expect(calls.some((c) => c.path.includes('/cancel'))).toBe(false);
    });

    it('account deletion closes a one-time row without calling the provider', async () => {
      const orderId = await onceCheckout();
      await post('/v1/billing/confirm', pay(orderId));
      calls = [];
      await cancelAllForUser(userId);
      expect(calls).toEqual([]);
      expect(await getSubscription(userId)).toMatchObject({ plan: 'free', status: 'canceled' });
    });
  });

  describe('Basic and plan changes', () => {
    const DAY_S = 86_400;
    const basicCheckout = async () => {
      const res = await post('/v1/billing/checkout', { plan: 'basic', interval: 'month', currency: 'INR' });
      expect(res.statusCode).toBe(200);
      return res.json().orderId as string;
    };
    /** An active Basic subscription 10 days into a 30-day period, its first charge on record as pay_b. */
    async function activeBasic(): Promise<string> {
      const id = await basicCheckout();
      const period = { id, current_start: now() - 10 * DAY_S, current_end: now() + 20 * DAY_S };
      await webhook('subscription.activated', period);
      await webhook('subscription.charged', period, { payment: { id: 'pay_b', invoice_id: 'inv_b', amount: 14900, currency: 'INR', created_at: now() } });
      return id;
    }

    it('sells Basic monthly at 14900 paise, monthly only, once too; Basic is Basic, not Pro', async () => {
      expect((await post('/v1/billing/checkout', { plan: 'basic', interval: 'quarter', currency: 'INR' })).json().code).toBe('invalid_input');
      expect((await post('/v1/billing/checkout', { plan: 'gold', interval: 'month', currency: 'INR' })).json().code).toBe('invalid_input');
      const id = await basicCheckout();
      expect(created()[0].body).toMatchObject({ plan_id: 'plan_basic', total_count: 120 });
      expect(created()[0].body.start_at).toBeUndefined();
      expect((await pool.query('SELECT plan, amount FROM subscriptions')).rows).toEqual([{ plan: 'basic', amount: 149 }]);
      await post('/v1/billing/confirm', confirmBody(id));
      expect(await getSubscription(userId)).toMatchObject({ plan: 'basic', status: 'active', nextPlan: null });
      expect((await post('/v1/billing/checkout', { plan: 'basic', interval: 'month', currency: 'INR' })).json())
        .toMatchObject({ code: 'already_subscribed', error: 'You already have Pro.' });

      await pool.query('TRUNCATE subscriptions CASCADE');
      const once = await post('/v1/billing/checkout', { plan: 'basic', interval: 'month', currency: 'INR', mode: 'once' });
      expect(once.json()).toMatchObject({ amount: 149, plan: 'basic', mode: 'once' });
      expect(calls.at(-1)).toMatchObject({ path: '/orders', body: { amount: 14900 } });
    });

    it('Basic -> Pro: Basic stays until Pro is paid, then is cancelled now and its unused days refunded', async () => {
      const basicId = await activeBasic();
      // Pro through change-plan or plain checkout: the same upgrade.
      const res = await post('/v1/billing/change-plan', { plan: 'pro', interval: 'quarter' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ plan: 'pro', amount: 799, mode: 'subscription' });
      expect(res.json().startsAt).toBeUndefined();
      expect(await getSubscription(userId)).toMatchObject({ plan: 'basic' }); // not paid yet
      expect(calls.some((c) => c.path.includes('/cancel'))).toBe(false);

      await post('/v1/billing/confirm', confirmBody(res.json().orderId));
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', interval: 'quarter' });
      expect(calls).toContainEqual({ method: 'POST', path: `/subscriptions/${basicId}/cancel`, body: { cancel_at_cycle_end: 0 } });
      const refunds = calls.filter((c) => c.path === '/payments/pay_b/refund');
      expect(refunds).toHaveLength(1);
      // 20 of 30 days unused: two thirds of ₹149, in paise.
      expect(refunds[0].body.amount).toBeGreaterThanOrEqual(9930);
      expect(refunds[0].body.amount).toBeLessThanOrEqual(9934);
      expect((await pool.query('SELECT status FROM subscriptions WHERE provider_subscription_id = $1', [basicId])).rows[0].status).toBe('canceled');

      // A late activation webhook for the same Pro does not refund twice.
      await webhook('subscription.activated', { id: res.json().orderId, current_start: now(), current_end: now() + 91 * DAY_S });
      await new Promise((r) => setTimeout(r, 50));
      expect(calls.filter((c) => c.path === '/payments/pay_b/refund')).toHaveLength(1);
    });

    it('Pro -> Basic: at renewal, through a Basic subscription that starts when Pro ends', async () => {
      const proId = await checkout();
      await post('/v1/billing/confirm', confirmBody(proId));
      const proEnd = (await getSubscription(userId)).currentPeriodEnd!;
      // Down only through change-plan; and not for Free.
      expect((await post('/v1/billing/checkout', { plan: 'basic', interval: 'month', currency: 'INR' })).statusCode).toBe(409);
      expect((await post('/v1/billing/change-plan', { plan: 'pro', interval: 'month' })).statusCode).toBe(409);
      expect((await post('/v1/billing/change-plan', { plan: 'basic', interval: 'month', mode: 'once' })).statusCode).toBe(400);

      const res = await post('/v1/billing/change-plan', { plan: 'basic', interval: 'month' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ plan: 'basic', amount: 149, mode: 'subscription', startsAt: proEnd });
      expect(created().at(-1)!.body).toMatchObject({ plan_id: 'plan_basic', start_at: Date.parse(proEnd) / 1000 });
      const basicId = res.json().orderId;

      // Authorised (nothing charged until start_at): Pro is cancelled at cycle end and shows what comes next.
      mockRazorpay('authenticated');
      await post('/v1/billing/confirm', confirmBody(basicId, 'pay_auth'));
      expect(calls).toContainEqual({ method: 'POST', path: `/subscriptions/${proId}/cancel`, body: { cancel_at_cycle_end: 1 } });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', cancelAtPeriodEnd: true, nextPlan: 'basic', currentPeriodEnd: proEnd });

      // Pro runs out; Basic's first charge activates it, closing Pro with nothing to refund.
      await pool.query(`UPDATE subscriptions SET current_period_end = now() + interval '1 minute' WHERE provider_subscription_id = $1`, [proId]);
      mockRazorpay();
      await webhook('subscription.activated', { id: basicId, current_start: now(), current_end: now() + 30 * DAY_S });
      await vi.waitFor(async () => expect(await getSubscription(userId)).toMatchObject({ plan: 'basic', status: 'active', nextPlan: null }));
      expect(calls.some((c) => c.path.endsWith('/refund'))).toBe(false);
    });

    it('the authenticated webhook schedules the switch too; Free cannot change plan', async () => {
      expect((await post('/v1/billing/change-plan', { plan: 'basic', interval: 'month' })).json().code).toBe('no_subscription');
      const proId = await checkout();
      await post('/v1/billing/confirm', confirmBody(proId));
      const basicId = (await post('/v1/billing/change-plan', { plan: 'basic', interval: 'month' })).json().orderId;
      await webhook('subscription.authenticated', { id: basicId, status: 'authenticated' });
      await vi.waitFor(async () => expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', nextPlan: 'basic' }));
      expect(calls.filter((c) => c.path === `/subscriptions/${proId}/cancel`)).toEqual([
        { method: 'POST', path: `/subscriptions/${proId}/cancel`, body: { cancel_at_cycle_end: 1 } },
      ]);
    });

    it('a plan changed at Razorpay is applied by subscription.updated and by reconcile', async () => {
      const id = await checkout();
      await post('/v1/billing/confirm', confirmBody(id));
      await webhook('subscription.updated', { id, status: 'active', plan_id: 'plan_quarter', current_start: now(), current_end: now() + 91 * DAY_S });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'pro', interval: 'quarter', status: 'active' });
      expect((await pool.query('SELECT amount FROM subscriptions')).rows).toEqual([{ amount: 799 }]);

      mockRazorpay('active', { plan_id: 'plan_basic' });
      expect(await reconcileSubscriptions()).toMatchObject({ updated: 1 });
      expect(await getSubscription(userId)).toMatchObject({ plan: 'basic', interval: 'month' });
      // An unknown plan id leaves the plan alone.
      mockRazorpay('active', { plan_id: 'plan_someone_else' });
      await reconcileSubscriptions();
      expect((await getSubscription(userId)).plan).toBe('basic');
    });
  });
});

describe('early-joiner price and GET /v1/pricing', () => {
  const orderSig = (orderId: string, paymentId: string) => hmac('key-secret', `${orderId}|${paymentId}`);
  const order = async () => {
    const res = await post('/v1/billing/checkout', { plan: 'basic', interval: 'month', currency: 'INR', mode: 'once' });
    expect(res.statusCode).toBe(200);
    return res.json() as { orderId: string; amount: number };
  };
  /** n captured, paid Pro purchases of other accounts (receipts as grantOnce writes them). */
  const buyers = async (n: number, status = 'paid') => {
    for (let i = 0; i < n; i++) {
      const u = (await pool.query(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [`b${Date.now()}${Math.random()}@x.com`])).rows[0].id;
      const s = (await pool.query(
        `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, once)
         VALUES ($1, 'razorpay', $2, 'basic', 'active', 'month', 'INR', 149, TRUE) RETURNING id`, [u, `o_${Math.random()}`])).rows[0].id;
      await pool.query(`INSERT INTO invoices (id, user_id, subscription_id, provider, amount, currency, status) VALUES ($1,$2,$3,'razorpay',149,'INR',$4)`, [`p_${Math.random()}`, u, s, status]);
    }
  };
  const pricing = async () => (await app.inject({ method: 'GET', url: '/v1/pricing' })).json();

  it('199 buyers: the next is still early; 200: list. Orders are charged by the server', async () => {
    await buyers(199);
    expect(await pricing()).toMatchObject({ list: 199, price: 149, early: { active: true, limit: 200, taken: 199, left: 1 } });
    expect((await order()).amount).toBe(149);
    expect(calls.at(-1)).toMatchObject({ path: '/orders', body: { amount: 14900 } });
    await buyers(1);
    expect(await pricing()).toMatchObject({ price: 199, early: { active: false, taken: 200, left: 0 } });
    await pool.query(`TRUNCATE subscriptions CASCADE`); await buyers(201);
    expect(await pricing()).toMatchObject({ price: 199, early: { taken: 200, left: 0 } }); // taken never shows above the limit
    await pool.query(`DELETE FROM subscriptions WHERE user_id = $1`, [userId]);
    expect((await order()).amount).toBe(199);
    expect(calls.at(-1)).toMatchObject({ body: { amount: 19900 } });
  });

  it('an order created at 149 is granted when captured after the cap filled; the receipt shows list, discount, paid', async () => {
    const o = await order();
    expect(o.amount).toBe(149);
    await buyers(200);
    expect((await pricing()).price).toBe(199);
    payments.pay_e = { id: 'pay_e', order_id: o.orderId, status: 'captured', amount: 14900, currency: 'INR', created_at: now() };
    const res = await post('/v1/billing/confirm', { orderId: o.orderId, paymentId: 'pay_e', signature: orderSig(o.orderId, 'pay_e') });
    expect(res.json().subscription).toMatchObject({ plan: 'basic', status: 'active' });
    const inv = (await app.inject({ method: 'GET', url: '/v1/billing/invoices', headers: { 'x-test-user': userId } })).json();
    expect(inv[0]).toMatchObject({ amount: 149, list_price: 199, discount: 50, status: 'paid' });
  });

  it('refunded, failed and admin-granted purchases do not count (a refund reopens its spot)', async () => {
    await buyers(3, 'refunded');
    await pool.query(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, once)
      VALUES ($1, 'admin', 'adm_1', 'basic', 'active', 'month', 'INR', 0, FALSE)`, [userId]);
    await buyers(2);
    expect((await pricing()).early).toMatchObject({ taken: 2, left: 198 });
  });

  it('per_action comes from the credit weights', async () => {
    const p = await pricing();
    expect(p).toMatchObject({ currency: 'INR', credits: 400, validity_days: 30 });
    expect(p.per_action.find((a: any) => a.key === 'answer').credits).toBe(0.25);
    expect(p.per_action.find((a: any) => a.key === 'tailor').credits).toBe(1);
  });
});
