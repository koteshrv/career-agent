import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { secretEquals } from '../app';
import { config } from '../config';
import { env, razorpay, UpstreamError, verifyPaymentSignature, verifyWebhookSignature, type RazorpaySubscription } from './razorpay';
import { getSessionPayload, requireUser, type Subscription } from './session';
import { freeMonthlyCredits } from './credits';

// 'year' is no longer sold; rows from before stay valid until their period ends.
export type BillingInterval = 'month' | 'quarter' | 'year';
export type Currency = 'INR' | 'USD';

const NO_SUBSCRIPTION: Subscription = {
  plan: 'free', status: 'none', interval: null, currency: null,
  currentPeriodEnd: null, cancelAtPeriodEnd: false, provider: null, pastDue: false,
};
const PAST_DUE_GRACE_MS = 3 * 86_400_000;
const CHECKOUT_REUSE_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
const PERIOD_DAYS: Record<BillingInterval, number> = { month: 30, quarter: 91, year: 365 };
// Charges before Razorpay ends the subscription: ten years either way.
const TOTAL_COUNT: Record<BillingInterval, number> = { month: 120, quarter: 40, year: 10 };

/** The plans on sale: INR only (USD waits for Stripe), and only those with a Razorpay plan id. */
export function planCatalogue(): { interval: BillingInterval; currency: Currency; amount: number }[] {
  const prices: [BillingInterval, number][] = [['month', config.priceInrMonthly], ['quarter', config.priceInrQuarterly]];
  return prices
    .filter(([interval, amount]) => amount > 0 && env(PLAN_ENV(interval, 'INR')))
    .map(([interval, amount]) => ({ interval, currency: 'INR', amount }));
}

interface SubscriptionRow {
  id: string;
  user_id: string | null;
  provider: 'razorpay' | 'stripe';
  provider_subscription_id: string;
  plan: string;
  status: 'created' | 'active' | 'past_due' | 'canceled';
  interval: BillingInterval;
  currency: Currency;
  amount: number;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
  created_at: Date;
}

/** The user's subscription that got past checkout: a live one first, else the latest. */
async function currentRow(userId: string): Promise<SubscriptionRow | null> {
  const { rows } = await pool.query(
    `SELECT * FROM subscriptions WHERE user_id = $1 AND status <> 'created'
     ORDER BY status IN ('active', 'past_due') DESC, updated_at DESC LIMIT 1`,
    [userId]
  );
  return rows[0] ?? null;
}

/**
 * Plan follows contract section 7: active → Pro; past_due → Pro until period
 * end + 3 days; canceled → Pro until period end; otherwise Free.
 */
export async function getSubscription(userId: string): Promise<Subscription> {
  const row = await currentRow(userId);
  if (!row) return NO_SUBSCRIPTION;
  const end = row.current_period_end?.getTime() ?? 0;
  const now = Date.now();
  const pro =
    row.status === 'active' ||
    (row.status === 'past_due' && now < end + PAST_DUE_GRACE_MS) ||
    (row.status === 'canceled' && now < end);
  return {
    plan: pro ? 'pro' : 'free',
    status: row.status === 'created' ? 'none' : row.status,
    interval: row.interval,
    currency: row.currency,
    currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    provider: row.provider,
    pastDue: row.status === 'past_due',
  };
}

/** Closes a row locally: Pro access ends now and there is nothing left to cancel. */
const markCanceled = (id: string) =>
  pool.query(
    `UPDATE subscriptions SET status = 'canceled', cancel_at_period_end = FALSE,
       current_period_end = LEAST(COALESCE(current_period_end, now()), now()), updated_at = now()
     WHERE id = $1`,
    [id]
  );

/**
 * One live subscription per user. When `keepId` becomes active (a second
 * checkout paid in another tab, say), the user's other paid subscriptions are
 * cancelled at the provider now and closed here, so nobody is charged twice.
 * Best effort: a provider failure is logged and the row left for a person.
 */
async function cancelOtherSubscriptions(userId: string, keepId: string, log?: FastifyBaseLogger): Promise<void> {
  const { rows } = await pool.query<SubscriptionRow>(
    `SELECT * FROM subscriptions WHERE user_id = $1 AND id <> $2 AND status IN ('active', 'past_due')`,
    [userId, keepId]
  );
  for (const row of rows) {
    try {
      await razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 0 });
      await markCanceled(row.id);
      log?.warn({ subscriptionId: row.provider_subscription_id, userId }, 'Cancelled a second live subscription');
    } catch (err) {
      log?.error({ err, subscriptionId: row.provider_subscription_id, userId }, 'Could not cancel a second live subscription');
    }
  }
}

/**
 * Account deletion: cancels every live subscription immediately (no further
 * charges). Throws if the provider refuses a paid one — the deletion still
 * goes ahead (see DELETE /v1/account), and the row is left uncanceled with
 * user_id NULL for reconcileSubscriptions() to retry. Unpaid checkouts are
 * best effort.
 */
export async function cancelAllForUser(userId: string): Promise<void> {
  const { rows } = await pool.query<SubscriptionRow>(
    `SELECT * FROM subscriptions WHERE user_id = $1 AND status <> 'canceled'`,
    [userId]
  );
  for (const row of rows) {
    try {
      await razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 0 });
    } catch (err) {
      if (row.status !== 'created') throw err;
    }
    await markCanceled(row.id);
  }
}

const fail = (reply: FastifyReply, status: number, code: string, error: string) =>
  reply.status(status).send({ error, code });

const PLAN_ENV = (interval: BillingInterval, currency: Currency) =>
  `RAZORPAY_PLAN_PRO_${currency}_${interval.toUpperCase()}`;

const toDate = (unixSeconds: number | null | undefined) =>
  typeof unixSeconds === 'number' ? new Date(unixSeconds * 1000) : null;

/** Turns a provider failure into 502 upstream; anything else propagates. */
async function upstream<T>(reply: FastifyReply, request: FastifyRequest, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof UpstreamError)) throw err;
    request.log.error({ err }, 'Payment provider call failed');
    fail(reply, 502, 'upstream', 'The payment provider is not responding. Please try again in a minute.');
    return undefined;
  }
}

async function checkout(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request);
  const { interval, currency } = (request.body ?? {}) as { interval?: unknown; currency?: unknown };
  if ((interval !== 'month' && interval !== 'quarter') || (currency !== 'INR' && currency !== 'USD')) {
    return fail(reply, 400, 'invalid_input', 'Choose a monthly or 3-month plan in INR or USD.');
  }
  if (currency === 'USD') {
    // ponytail: Stripe is not built yet; USD answers 501 until it ships.
    return fail(reply, 501, 'not_implemented', 'Payments in USD are not available yet. Please pay in INR.');
  }
  const amount = interval === 'month' ? config.priceInrMonthly : config.priceInrQuarterly;
  const planId = env(PLAN_ENV(interval, currency));
  if (amount <= 0) return fail(reply, 400, 'invalid_input', 'That plan is not available.');
  if (!planId || !env('RAZORPAY_KEY_ID') || !env('RAZORPAY_KEY_SECRET')) {
    request.log.error({ planEnv: PLAN_ENV(interval, currency) }, 'Razorpay is not configured');
    return fail(reply, 503, 'internal', 'Payments are not available right now. Please try again later.');
  }
  const allowed = await checkRateLimit(user.id, 5, 600, 'billing-checkout').catch(() => true);
  if (!allowed) {
    reply.header('Retry-After', 600);
    return fail(reply, 429, 'rate_limited', 'Too many checkout attempts. Please wait a few minutes and try again.');
  }
  if ((await getSubscription(user.id)).plan === 'pro') {
    return fail(reply, 409, 'already_subscribed', 'You already have Pro.');
  }
  // Past the grace period a past_due subscription is Free but still live: the provider keeps retrying the charge.
  const live = await pool.query(`SELECT 1 FROM subscriptions WHERE user_id = $1 AND status IN ('active', 'past_due')`, [user.id]);
  if (live.rowCount) {
    return fail(reply, 409, 'already_subscribed', 'Your subscription has a payment due. Update the payment method, or cancel it before starting a new one.');
  }

  const order = (subscriptionId: string) => ({
    provider: 'razorpay' as const, orderId: subscriptionId, keyId: env('RAZORPAY_KEY_ID'), amount, currency,
  });
  const reusable = (
    await pool.query(
      `SELECT provider_subscription_id FROM subscriptions
       WHERE user_id = $1 AND status = 'created' AND interval = $2 AND currency = $3 AND amount = $4
         AND created_at > now() - $5 * interval '1 millisecond'
       ORDER BY created_at DESC LIMIT 1`,
      [user.id, interval, currency, amount, CHECKOUT_REUSE_MS]
    )
  ).rows[0];
  if (reusable) return order(reusable.provider_subscription_id);

  const created = await upstream(reply, request, () =>
    razorpay<RazorpaySubscription>('POST', '/subscriptions', {
      plan_id: planId,
      total_count: TOTAL_COUNT[interval],
      customer_notify: 1,
      notes: { user_id: user.id },
    })
  );
  if (!created) return reply;
  await pool.query(
    `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount)
     VALUES ($1, 'razorpay', $2, 'pro', 'created', $3, $4, $5)`,
    [user.id, created.id, interval, currency, amount]
  );
  return order(created.id);
}

async function confirm(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request);
  const { orderId, paymentId, signature } = (request.body ?? {}) as Record<string, unknown>;
  if (typeof orderId !== 'string' || typeof paymentId !== 'string' || typeof signature !== 'string') {
    return fail(reply, 400, 'invalid_input', 'The payment confirmation is incomplete.');
  }
  if (!verifyPaymentSignature(paymentId, orderId, signature)) {
    return fail(reply, 400, 'bad_signature', 'We could not verify this payment. If you were charged, it will be confirmed shortly.');
  }
  const row: SubscriptionRow | undefined = (
    await pool.query(`SELECT * FROM subscriptions WHERE provider_subscription_id = $1 AND user_id = $2`, [orderId, user.id])
  ).rows[0];
  if (!row) return fail(reply, 404, 'not_found', 'That payment does not belong to this account.');

  if (row.status === 'created') {
    const remote = await upstream(reply, request, () =>
      razorpay<RazorpaySubscription>('GET', `/subscriptions/${orderId}`)
    );
    if (!remote) return reply;
    // Only an active subscription is Pro. 'authenticated' (mandate set up, nothing charged yet) stays pending
    // ('created'); the activation webhook or the reconcile moves it on.
    if (STATUS_BY_REMOTE[remote.status] === 'active') {
      const start = toDate(remote.current_start) ?? new Date();
      const end = toDate(remote.current_end) ?? new Date(start.getTime() + (PERIOD_DAYS[row.interval] ?? 30) * DAY_MS);
      // Guarded by status: the activation webhook may have got here first.
      const { rowCount } = await pool.query(
        `UPDATE subscriptions SET status = 'active', current_period_start = $2, current_period_end = $3, updated_at = now()
         WHERE id = $1 AND status = 'created'`,
        [row.id, start, end]
      );
      if (rowCount) await cancelOtherSubscriptions(user.id, row.id, request.log);
    }
  }
  return getSessionPayload(user.id);
}

async function cancel(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request);
  const row = await currentRow(user.id);
  if (!row || (row.status !== 'active' && row.status !== 'past_due') || row.cancel_at_period_end) {
    return fail(reply, 400, 'no_subscription', 'There is no active subscription to cancel.');
  }
  const ok = await upstream(reply, request, () =>
    razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 1 })
  );
  if (!ok) return reply;
  await pool.query(`UPDATE subscriptions SET cancel_at_period_end = TRUE, updated_at = now() WHERE id = $1`, [row.id]);
  return getSessionPayload(user.id);
}

async function resume(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request);
  const row = await currentRow(user.id);
  if (!row || !row.cancel_at_period_end || !row.current_period_end || row.current_period_end.getTime() <= Date.now()) {
    return fail(reply, 400, 'no_subscription', 'There is no pending cancellation to undo. Start a new subscription instead.');
  }
  // Undoes the cancel_at_cycle_end scheduled by cancel().
  const ok = await upstream(reply, request, () =>
    razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel_scheduled_changes`)
  );
  if (!ok) return reply;
  await pool.query(
    `UPDATE subscriptions SET cancel_at_period_end = FALSE, status = 'active', updated_at = now() WHERE id = $1`,
    [row.id]
  );
  return getSessionPayload(user.id);
}

async function invoices(request: FastifyRequest) {
  const user = await requireUser(request);
  const { rows } = await pool.query(
    `SELECT id, issued_at, amount, currency, status, url FROM invoices WHERE user_id = $1 ORDER BY issued_at DESC`,
    [user.id]
  );
  return rows.map((r) => ({
    id: r.id, date: r.issued_at.toISOString(), amount: Number(r.amount), currency: r.currency, status: r.status, url: r.url,
  }));
}

// subscription.authenticated is left out on purpose: the mandate is set up but
// nothing has been charged, so the row stays 'created' (pending) until
// subscription.activated or .charged.
const STATUS_BY_EVENT: Record<string, SubscriptionRow['status']> = {
  'subscription.activated': 'active',
  'subscription.charged': 'active',
  'subscription.pending': 'past_due',
  'subscription.halted': 'past_due',
  'subscription.cancelled': 'canceled',
  'subscription.completed': 'canceled',
};

/**
 * The source of truth for subscription state. Verifies the signature over the
 * raw bytes, then records the event id and applies it in one transaction: a
 * duplicate is a no-op, and a failure rolls back so Razorpay's retry runs it
 * again.
 */
async function razorpayWebhook(request: FastifyRequest, reply: FastifyReply) {
  const raw = request.body;
  if (!Buffer.isBuffer(raw) || !verifyWebhookSignature(raw, request.headers['x-razorpay-signature'])) {
    return fail(reply, 400, 'bad_signature', 'Invalid signature.');
  }
  const eventId = request.headers['x-razorpay-event-id'];
  let event: any;
  try {
    event = JSON.parse(raw.toString('utf-8'));
  } catch {
    return fail(reply, 400, 'invalid_input', 'Invalid JSON.');
  }
  if (typeof eventId !== 'string' || !eventId || typeof event?.event !== 'string') {
    return fail(reply, 400, 'invalid_input', 'Missing event id or type.');
  }

  // Provider calls wait until after COMMIT: the transaction must not hold its locks across them.
  let activated: { id: string; user_id: string } | null = null;
  let refunded: { id: string; provider_subscription_id: string } | null = null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const fresh = await client.query(
      `INSERT INTO webhook_events (provider, id, type) VALUES ('razorpay', $1, $2) ON CONFLICT DO NOTHING`,
      [eventId, event.event]
    );
    if (fresh.rowCount === 0) {
      await client.query('ROLLBACK');
      return { ok: true };
    }

    const sub = event.payload?.subscription?.entity;
    const payment = event.payload?.payment?.entity;
    const status = STATUS_BY_EVENT[event.event];
    if (event.event === 'payment.failed') {
      request.log.warn({ paymentId: payment?.id, eventId }, 'Razorpay payment failed');
    } else if (event.event === 'refund.processed') {
      // A full refund ends Pro now; a partial one (a goodwill credit) changes nothing.
      const amount = Number(payment?.amount);
      if (amount > 0 && Number(payment?.amount_refunded) >= amount) {
        const invoice = await client.query(
          `UPDATE invoices SET status = 'refunded' WHERE id = ANY($1::text[]) RETURNING subscription_id`,
          [[payment.invoice_id, payment.id].filter((v) => typeof v === 'string')]
        );
        const subscriptionId = invoice.rows[0]?.subscription_id;
        if (subscriptionId) {
          const closed = await client.query(
            `UPDATE subscriptions SET status = 'canceled', cancel_at_period_end = FALSE,
               current_period_end = LEAST(COALESCE(current_period_end, now()), now()), updated_at = now()
             WHERE id = $1 RETURNING id, provider_subscription_id`,
            [subscriptionId]
          );
          refunded = closed.rows[0] ?? null;
        } else {
          request.log.warn({ paymentId: payment?.id, eventId }, 'Refund for a payment with no recorded invoice');
        }
      }
    } else if (status && typeof sub?.id === 'string') {
      // ponytail: applies events in arrival order; Razorpay can deliver out of
      // order (rare). reconcileSubscriptions() below fixes the drift.
      const updated = await client.query(
        `UPDATE subscriptions SET status = $2,
           current_period_start = COALESCE($3, current_period_start),
           current_period_end = COALESCE($4, current_period_end),
           cancel_at_period_end = CASE WHEN $2 = 'canceled' THEN TRUE ELSE cancel_at_period_end END,
           updated_at = now()
         WHERE provider_subscription_id = $1
         RETURNING id, user_id`,
        [sub.id, status, toDate(sub.current_start), toDate(sub.current_end)]
      );
      const local = updated.rows[0];
      if (local?.user_id && status === 'active') activated = local;
      if (!local) {
        request.log.warn({ subscriptionId: sub.id, eventId }, 'Razorpay webhook for an unknown subscription');
      } else if (event.event === 'subscription.charged' && typeof payment?.id === 'string') {
        await client.query(
          `INSERT INTO invoices (id, user_id, subscription_id, provider, amount, currency, status, url, issued_at)
           VALUES ($1, $2, $3, 'razorpay', $4, $5, 'paid', NULL, COALESCE($6, now()))
           ON CONFLICT (id) DO NOTHING`,
          [payment.invoice_id || payment.id, local.user_id, local.id, Number(payment.amount) / 100, payment.currency, toDate(payment.created_at)]
        );
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (activated) await cancelOtherSubscriptions(activated.user_id, activated.id, request.log);
  if (refunded) {
    // Stops future charges. Best effort: the row is already closed, and a failure here is for a person to finish.
    await razorpay('POST', `/subscriptions/${refunded.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 0 })
      .catch((err) => request.log.error({ err, subscriptionId: refunded!.provider_subscription_id }, 'Could not cancel a refunded subscription'));
  }
  return { ok: true };
}

/**
 * Razorpay's own subscription states, mapped to ours. 'created' means checkout
 * was never paid; anything we do not know is left alone.
 */
const STATUS_BY_REMOTE: Record<string, SubscriptionRow['status']> = {
  created: 'created', authenticated: 'created', active: 'active',
  pending: 'past_due', halted: 'past_due', paused: 'past_due',
  cancelled: 'canceled', completed: 'canceled', expired: 'canceled',
};

/**
 * Re-checks every subscription that is not canceled against Razorpay and
 * re-applies what the provider says, so a missed or out-of-order webhook
 * cannot strand a paying user on past_due or free (or keep an unpaid one on
 * Pro). Idempotent: a row already in the remote state is not written.
 * Called by cron through POST /v1/billing/reconcile.
 *
 * It is also the retry path for a deletion the provider would not take: a row
 * whose user_id is NULL belongs to a deleted account (ON DELETE SET NULL is
 * the only thing that nulls it), so it is cancelled here instead of read.
 * Deletion therefore needs this on cron to stop the charges.
 */
export async function reconcileSubscriptions(
  log?: FastifyBaseLogger,
  max = 500
): Promise<{ checked: number; updated: number; failed: number }> {
  const { rows } = await pool.query<SubscriptionRow>(
    `SELECT * FROM subscriptions WHERE provider = 'razorpay' AND status <> 'canceled'
     ORDER BY updated_at ASC LIMIT $1`,
    [max]
  );
  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    // A deleted account's subscription is cancelled, not read: there is no one
    // left to charge for.
    if (!row.user_id) {
      try {
        await razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 0 });
      } catch (err) {
        // An unpaid checkout can never be charged and Razorpay refuses to
        // cancel it: close it here rather than retry it forever.
        if (row.status !== 'created') {
          failed++;
          log?.warn({ err, subscriptionId: row.provider_subscription_id }, 'Reconcile could not cancel a deleted account subscription');
          continue;
        }
      }
      await markCanceled(row.id);
      updated++;
      log?.info({ subscriptionId: row.provider_subscription_id }, 'Reconcile cancelled a deleted account subscription');
      continue;
    }

    let remote: RazorpaySubscription;
    try {
      remote = await razorpay<RazorpaySubscription>('GET', `/subscriptions/${row.provider_subscription_id}`);
    } catch (err) {
      failed++;
      log?.warn({ err, subscriptionId: row.provider_subscription_id }, 'Reconcile could not reach Razorpay');
      continue;
    }
    const status = STATUS_BY_REMOTE[remote.status];
    if (!status) {
      failed++;
      log?.warn({ status: remote.status, subscriptionId: remote.id }, 'Reconcile saw an unknown Razorpay status');
      continue;
    }
    const start = toDate(remote.current_start);
    const end = toDate(remote.current_end);
    const { rowCount } = await pool.query(
      `UPDATE subscriptions SET status = $2,
         current_period_start = COALESCE($3, current_period_start),
         current_period_end = COALESCE($4, current_period_end),
         cancel_at_period_end = CASE WHEN $2 = 'canceled' THEN TRUE ELSE cancel_at_period_end END,
         updated_at = now()
       WHERE id = $1
         AND (status <> $2
              OR current_period_start IS DISTINCT FROM COALESCE($3, current_period_start)
              OR current_period_end IS DISTINCT FROM COALESCE($4, current_period_end))`,
      [row.id, status, start, end]
    );
    if (rowCount) {
      updated++;
      log?.info({ subscriptionId: remote.id, from: row.status, to: status }, 'Reconcile corrected a subscription');
      if (status === 'active' && row.status !== 'active') await cancelOtherSubscriptions(row.user_id, row.id, log);
    }
  }
  if (rows.length) log?.info({ checked: rows.length, updated, failed }, 'Subscription reconcile finished');
  return { checked: rows.length, updated, failed };
}

export async function billingRoutes(app: FastifyInstance) {
  app.post('/v1/billing/checkout', checkout);
  app.post('/v1/billing/confirm', confirm);
  app.post('/v1/billing/subscription/cancel', cancel);
  app.post('/v1/billing/subscription/resume', resume);
  app.get('/v1/billing/invoices', invoices);
  // Public: the pricing page reads it signed out. A web client that gets 404 (an older API) offers monthly only;
  // free_credits is Free's monthly allowance (absent on an older API: show none).
  app.get('/v1/billing/plans', async () => ({ plans: planCatalogue(), free_credits: freeMonthlyCredits() }));

  // Raw bytes for signature verification, scoped to the webhook route only.
  app.register(async (webhooks) => {
    webhooks.removeAllContentTypeParsers();
    webhooks.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    webhooks.post('/v1/billing/webhooks/razorpay', razorpayWebhook);

    // Cron, not a browser: no Origin/CSRF check (src/saas/index.ts skips this
    // path) and any content-type, authenticated by CRON_TOKEN. Unknown or
    // missing token answers 404, so the route is not discoverable.
    webhooks.post('/v1/billing/reconcile', async (request, reply) => {
      if (!secretEquals(request.headers['x-cron-token'], config.cronToken)) {
        return fail(reply, 404, 'not_found', 'Not found.');
      }
      return reconcileSubscriptions(request.log);
    });
  });
}
