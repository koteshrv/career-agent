import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { secretEquals } from '../app';
import { config } from '../config';
import { env, razorpay, UpstreamError, verifyOrderSignature, verifyPaymentSignature, verifyWebhookSignature, type RazorpaySubscription } from './razorpay';
import { getSessionPayload, requireUser, type PlanId, type Subscription } from './session';
import { addMonths, creditWeights, planCredits } from './credits';
import { currentPrice, listPaise } from './pricing';

// 'year' is no longer sold; rows from before stay valid until their period ends.
export type BillingInterval = 'month' | 'quarter' | 'year';
export type Currency = 'INR' | 'USD';

const NO_SUBSCRIPTION: Subscription = {
  plan: 'free', status: 'none', interval: null, currency: null,
  currentPeriodEnd: null, cancelAtPeriodEnd: false, provider: null, pastDue: false, once: false, nextPlan: null,
};
const PAST_DUE_GRACE_MS = 3 * 86_400_000;
// A checkout expires at Razorpay after 30 minutes (expire_by); it is handed out
// again only in its first 20, so a reused one still leaves time to pay.
const CHECKOUT_EXPIRY_S = 30 * 60;
const CHECKOUT_REUSE_MS = 20 * 60_000;
const DAY_MS = 86_400_000;
const PERIOD_DAYS: Record<BillingInterval, number> = { month: 30, quarter: 91, year: 365 };
// Charges before Razorpay ends the subscription: ten years either way.
const TOTAL_COUNT: Record<BillingInterval, number> = { month: 120, quarter: 40, year: 10 };

export type PaidPlan = Exclude<PlanId, 'free'>;
// What is sold, Pro first: web builds before Basic pick the first plan of each interval. Basic is monthly only.
const SOLD: [PaidPlan, BillingInterval][] = [['pro', 'month'], ['pro', 'quarter'], ['basic', 'month']];

/** The price in rupees (the whole amount charged; no GST), or 0 when that plan is not sold. */
export function priceOf(plan: PaidPlan, interval: BillingInterval): number {
  if (plan === 'basic') return interval === 'month' ? config.priceInrBasicMonthly : 0;
  return interval === 'month' ? config.priceInrMonthly : interval === 'quarter' ? config.priceInrQuarterly : 0;
}

/** The passes on sale: INR only (USD waits for Stripe). Passes are one-time payments, so no Razorpay plan id is needed. */
export function planCatalogue(): { plan: PaidPlan; interval: BillingInterval; currency: Currency; amount: number }[] {
  return SOLD
    .map(([plan, interval]) => ({ plan, interval, currency: 'INR' as const, amount: priceOf(plan, interval) }))
    .filter((p) => p.amount > 0);
}

/** The tier, interval and price a Razorpay plan id sells, for plan changes made at Razorpay (webhook, reconcile). */
function planOf(planId: unknown): { plan: PaidPlan; interval: BillingInterval; amount: number } | null {
  if (typeof planId !== 'string' || !planId) return null;
  const hit = SOLD.find(([plan, interval]) => env(PLAN_ENV(plan, interval, 'INR')) === planId);
  return hit ? { plan: hit[0], interval: hit[1], amount: priceOf(hit[0], hit[1]) } : null;
}

interface SubscriptionRow {
  id: string;
  user_id: string | null;
  provider: 'razorpay' | 'stripe';
  provider_subscription_id: string;
  plan: PaidPlan;
  status: 'created' | 'active' | 'past_due' | 'canceled';
  interval: BillingInterval;
  currency: Currency;
  amount: number;
  current_period_start: Date | null;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
  /** A one-time payment: provider_subscription_id is a Razorpay order id. */
  once: boolean;
  /** The plan a scheduled downgrade switches to at current_period_end. */
  next_plan: PlanId | null;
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
 * Plan follows contract section 7: active → its plan (Basic or Pro); past_due
 * → that plan until period end + 3 days; canceled → until period end;
 * otherwise Free. A one-time payment is active with cancel_at_period_end. An active row
 * cancelled at cycle end waits for subscription.cancelled, but is over at
 * period end either way.
 */
export async function getSubscription(userId: string): Promise<Subscription> {
  const row = await currentRow(userId);
  if (!row) return NO_SUBSCRIPTION;
  const end = row.current_period_end?.getTime() ?? 0;
  const now = Date.now();
  const pro =
    (row.status === 'active' && !(row.cancel_at_period_end && now >= end)) ||
    (row.status === 'past_due' && now < end + PAST_DUE_GRACE_MS) ||
    (row.status === 'canceled' && now < end);
  return {
    plan: pro ? (row.plan === 'basic' ? 'basic' : 'pro') : 'free',
    status: row.status === 'created' ? 'none' : row.status,
    interval: row.interval,
    currency: row.currency,
    currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    provider: row.provider,
    pastDue: row.status === 'past_due',
    once: row.once,
    nextPlan: pro ? row.next_plan : null,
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
      // One already cancelled at cycle end (or a one-time payment) charges nothing more: it is only closed here.
      if (!row.cancel_at_period_end) {
        await razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 0 });
      }
    } catch (err) {
      log?.error({ err, subscriptionId: row.provider_subscription_id, userId }, 'Could not cancel a second live subscription');
      continue;
    }
    // Only the caller that closes the row refunds it: confirm, the webhook and reconcile can race here.
    const closed = await pool.query(
      `UPDATE subscriptions SET status = 'canceled', cancel_at_period_end = FALSE,
         current_period_end = LEAST(COALESCE(current_period_end, now()), now()), updated_at = now()
       WHERE id = $1 AND status IN ('active', 'past_due')`,
      [row.id]
    );
    if (!closed.rowCount) continue;
    log?.warn({ subscriptionId: row.provider_subscription_id, userId }, 'Cancelled a second live subscription');
    if (row.status === 'active') await refundUnused(row, log);
  }
}

/**
 * Refunds the unpaid-for rest of a closed row's last payment, pro rata by time: the fair credit when Basic gives
 * way to Pro mid-period (or a second checkout was paid in another tab). Best effort: a failure is logged for a
 * person. Razorpay refunds under ₹1 are not made.
 */
async function refundUnused(row: SubscriptionRow, log?: FastifyBaseLogger): Promise<void> {
  const start = row.current_period_start?.getTime() ?? 0;
  const end = row.current_period_end?.getTime() ?? 0;
  const now = Date.now();
  if (!start || end <= now || end <= start) return;
  const { rows } = await pool.query(
    `SELECT payment_id, amount FROM invoices WHERE subscription_id = $1 AND status = 'paid' AND payment_id IS NOT NULL
     ORDER BY issued_at DESC LIMIT 1`,
    [row.id]
  );
  const paid = rows[0];
  const paise = paid ? Math.floor((Number(paid.amount) * 100 * (end - now)) / (end - start)) : 0;
  if (paise < 100) {
    if (!paid) log?.warn({ subscriptionId: row.provider_subscription_id }, 'No payment on record to refund unused days from');
    return;
  }
  try {
    await razorpay('POST', `/payments/${encodeURIComponent(paid.payment_id)}/refund`, {
      amount: paise, notes: { reason: 'unused days after a plan change', subscription_id: row.provider_subscription_id },
    });
    log?.info({ subscriptionId: row.provider_subscription_id, paise }, 'Refunded the unused days of a replaced plan');
  } catch (err) {
    log?.error({ err, subscriptionId: row.provider_subscription_id, paise }, 'Could not refund unused days: refund them by hand');
  }
}

/**
 * A lower plan's subscription was authorised (a Pro -> Basic switch, starting at Pro's period end): Pro is cancelled
 * at cycle end and marked with what comes next. A higher or equal plan changes nothing here. Best effort.
 */
async function scheduleDowngrade(userId: string, row: Pick<SubscriptionRow, 'id' | 'plan'>, log?: FastifyBaseLogger): Promise<void> {
  const { rows } = await pool.query<SubscriptionRow>(
    `SELECT * FROM subscriptions WHERE user_id = $1 AND id <> $2 AND status = 'active' AND next_plan IS NULL`,
    [userId, row.id]
  );
  for (const live of rows.filter((r) => RANK[r.plan] > RANK[row.plan])) {
    try {
      if (!live.cancel_at_period_end) {
        await razorpay('POST', `/subscriptions/${live.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 1 });
      }
      await pool.query(
        `UPDATE subscriptions SET cancel_at_period_end = TRUE, next_plan = $2, updated_at = now() WHERE id = $1`,
        [live.id, row.plan]
      );
    } catch (err) {
      log?.error({ err, subscriptionId: live.provider_subscription_id, userId }, 'Could not schedule a switch to a lower plan');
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
    // A one-time payment never charges again: there is nothing to cancel at the provider.
    if (!row.once) {
      try {
        await razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: 0 });
      } catch (err) {
        if (row.status !== 'created') throw err;
      }
    }
    await markCanceled(row.id);
  }
}

const fail = (reply: FastifyReply, status: number, code: string, error: string) =>
  reply.status(status).send({ error, code });

const UNAVAILABLE = 'Payments are not available right now. Please try again later.';

/** Confirm and cancel: 10 per user per 10 minutes. Answers 429 and returns true when over. */
async function overMutateLimit(userId: string, reply: FastifyReply): Promise<boolean> {
  if (await checkRateLimit(userId, 10, 600, 'billing-mutate').catch(() => true)) return false;
  reply.header('Retry-After', 600);
  fail(reply, 429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
  return true;
}

// Razorpay plan amounts in paise, fetched once per plan id (a plan's amount cannot change).
const planAmounts = new Map<string, number>();

const PLAN_ENV = (plan: PaidPlan, interval: BillingInterval, currency: Currency) =>
  `RAZORPAY_PLAN_${plan.toUpperCase()}_${currency}_${interval.toUpperCase()}`;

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

interface RazorpayPayment {
  id: string; order_id?: string | null; status?: string; amount?: number; currency?: string; created_at?: number;
}

/** A captured payment of a one-time row's whole price, for that row's order. */
const paysFor = (row: SubscriptionRow, p: RazorpayPayment | undefined) =>
  !!p && p.status === 'captured' && p.order_id === row.provider_subscription_id &&
  Number(p.amount) === row.amount * 100 && p.currency === row.currency;

type Queryable = { query: typeof pool.query };

/**
 * Grants a paid one-time row its period, 30 days (or 3 months for the quarterly) from now, and records the receipt. Idempotent: confirm and
 * both webhooks (payment.captured, order.paid) may all arrive; only the first moves the row, the invoice insert is
 * keyed on the payment id. Returns the user id when this call activated it.
 */
async function grantOnce(db: Queryable, row: SubscriptionRow, payment: RazorpayPayment): Promise<string | null> {
  const start = new Date();
  // The monthly pass is sold and shown as 30 days (pricing page, terms), so it lasts exactly 30 days, not a calendar month.
  const end = row.interval === 'quarter' ? addMonths(start, 3) : new Date(start.getTime() + PERIOD_DAYS.month * 86_400_000);
  const { rows } = await db.query(
    `UPDATE subscriptions SET status = 'active', current_period_start = $2, current_period_end = $3,
       cancel_at_period_end = TRUE, updated_at = now()
     WHERE id = $1 AND status = 'created' RETURNING user_id`,
    [row.id, start, end]
  );
  await db.query(
    `INSERT INTO invoices (id, user_id, subscription_id, provider, amount, currency, status, url, issued_at, payment_id)
     SELECT $1::text, user_id, id, 'razorpay', $3::numeric, $4::text, 'paid', NULL, COALESCE($5::timestamptz, now()), $1::text
     FROM subscriptions WHERE id = $2
     ON CONFLICT (id) DO NOTHING`,
    [payment.id, row.id, Number(payment.amount) / 100, payment.currency, toDate(payment.created_at)]
  );
  return rows[0]?.user_id ?? null;
}

const RANK: Record<PlanId, number> = { free: 0, basic: 1, pro: 2 };
// Display labels only. The 149 pass (id 'basic') is sold as "Pro"; stored ids and API keys do not change.
const PLAN_NAME: Record<PlanId, string> = { free: 'Free', basic: 'Pro', pro: 'Pro' };

/**
 * POST /v1/billing/checkout {plan?, interval, currency, mode?}; plan defaults to 'pro' (older webs send none).
 * mode 'subscription' (default): a Razorpay subscription that renews. mode 'once': a Razorpay order for one period,
 * no auto-renew, for cards and UPI that cannot hold a recurring mandate.
 *
 * A Basic user may check out Pro: that is the upgrade. Basic stays until Pro is paid; Pro's activation then cancels
 * Basic and refunds its unused days (cancelOtherSubscriptions). Razorpay's own plan update (PATCH /subscriptions/:id)
 * is not used: it refuses UPI and e-mandate subscriptions and lets domestic-card ones change only their offer, so it
 * would fail for almost every Indian payer.
 */
const checkout = (request: FastifyRequest, reply: FastifyReply) => beginCheckout(request, reply, false);

/**
 * POST /v1/billing/change-plan {plan, interval, mode?}. Up (Basic -> Pro): the checkout above, at once. Down
 * (Pro -> Basic): a Basic subscription that starts when Pro's period ends (start_at); once the payer authorises it,
 * Pro is cancelled at cycle end (scheduleDowngrade), so Basic's first charge lands as Pro runs out.
 */
const changePlan = (request: FastifyRequest, reply: FastifyReply) => beginCheckout(request, reply, true);

async function beginCheckout(request: FastifyRequest, reply: FastifyReply, change: boolean) {
  const user = await requireUser(request);
  const body = (request.body ?? {}) as { plan?: unknown; interval?: unknown; currency?: unknown; mode?: unknown };
  const { interval, mode } = body;
  const plan = body.plan ?? 'pro';
  const currency = body.currency ?? 'INR';
  if ((plan !== 'pro' && plan !== 'basic') || (interval !== 'month' && interval !== 'quarter') ||
      (currency !== 'INR' && currency !== 'USD') || (mode !== undefined && mode !== 'subscription' && mode !== 'once')) {
    return fail(reply, 400, 'invalid_input', 'Choose a plan, a billing interval and INR or USD.');
  }
  // The web always asks for a one-time pass (mode 'once'); a renewing subscription needs Razorpay plan ids, which production does not have.
  const once = mode === 'once';
  if (currency === 'USD') {
    // ponytail: Stripe is not built yet; USD answers 501 until it ships.
    return fail(reply, 501, 'not_implemented', 'Payments in USD are not available yet. Please pay in INR.');
  }
  // The one-time Pro pass is priced by src/saas/pricing.ts (early-joiner price, then list); never by the client.
  const amount = plan === 'basic' && interval === 'month' && mode === 'once' ? (await currentPrice()).rupees : priceOf(plan, interval);
  const planEnv = PLAN_ENV(plan, interval, currency);
  const planId = once ? '' : env(planEnv);
  if (amount <= 0) return fail(reply, 400, 'invalid_input', 'That plan is not available.');
  if ((!once && !planId) || !env('RAZORPAY_KEY_ID') || !env('RAZORPAY_KEY_SECRET') || !env('RAZORPAY_WEBHOOK_SECRET')) {
    request.log.error({ planEnv }, 'Razorpay is not configured');
    return fail(reply, 503, 'internal', UNAVAILABLE);
  }

  // Free buys any plan; a paid plan only moves up through checkout, and down only through change-plan.
  const current = await getSubscription(user.id);
  const up = RANK[plan] > RANK[current.plan];
  const down = RANK[plan] < RANK[current.plan];
  if (current.plan !== 'free') {
    if (!up && !(change && down)) {
      return fail(reply, 409, 'already_subscribed', `You already have ${PLAN_NAME[current.plan]}.`);
    }
    if (current.pastDue) {
      return fail(reply, 409, 'already_subscribed', 'Your subscription has a payment due. Update the payment method first.');
    }
    if (down && once) return fail(reply, 400, 'invalid_input', 'Switching plan at renewal needs a subscription, not a one-time payment.');
  } else if (change) {
    return fail(reply, 400, 'no_subscription', 'There is no plan to change. Choose a plan instead.');
  }

  const allowed = await checkRateLimit(user.id, 5, 600, 'billing-checkout').catch(() => true);
  if (!allowed) {
    reply.header('Retry-After', 600);
    return fail(reply, 429, 'rate_limited', 'Too many checkout attempts. Please wait a few minutes and try again.');
  }
  // PRICE_INR_* is the whole price (no GST is charged); the Razorpay plan must charge exactly it, in paise.
  if (!once) {
    let planAmount = planAmounts.get(planId);
    if (planAmount === undefined) {
      const remotePlan = await upstream(reply, request, () => razorpay<{ item?: { amount?: number } }>('GET', `/plans/${planId}`));
      if (!remotePlan) return reply;
      planAmount = Number(remotePlan.item?.amount);
      planAmounts.set(planId, planAmount);
    }
    if (planAmount !== amount * 100) {
      request.log.error({ planId, planAmount, expected: amount * 100 }, 'Razorpay plan amount is not the price');
      return fail(reply, 503, 'internal', UNAVAILABLE);
    }
  }
  if (current.plan === 'free') {
    // Past the grace period a past_due subscription is Free but still live: the provider keeps retrying the charge.
    // One cancelled at cycle end whose period is over is not: Razorpay charges it no more.
    const live = await pool.query(
      `SELECT 1 FROM subscriptions WHERE user_id = $1 AND status IN ('active', 'past_due')
         AND NOT (cancel_at_period_end AND current_period_end <= now())`,
      [user.id]
    );
    if (live.rowCount) {
      return fail(reply, 409, 'already_subscribed', 'Your subscription has a payment due. Update the payment method, or cancel it before starting a new one.');
    }
  }

  if (once) {
    const created = await upstream(reply, request, () =>
      razorpay<{ id: string }>('POST', '/orders', {
        amount: amount * 100, currency, receipt: user.id, notes: { user_id: user.id, plan, interval },
      })
    );
    if (!created) return reply;
    // ponytail: a new order per attempt, never reused; an unpaid one stays 'created' and is never read again.
    await pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount, once)
       VALUES ($1, 'razorpay', $2, $3, 'created', $4, $5, $6, TRUE)`,
      [user.id, created.id, plan, interval, currency, amount]
    );
    return { provider: 'razorpay' as const, orderId: created.id, keyId: env('RAZORPAY_KEY_ID'), amount, currency, plan, mode: 'once' as const };
  }

  // A downgrade starts when the current period ends; anything else now.
  const startAt = down && current.currentPeriodEnd ? Math.floor(Date.parse(current.currentPeriodEnd) / 1000) : null;
  const order = (subscriptionId: string) => ({
    provider: 'razorpay' as const, orderId: subscriptionId, keyId: env('RAZORPAY_KEY_ID'), amount, currency, plan,
    mode: 'subscription' as const, ...(startAt ? { startsAt: new Date(startAt * 1000).toISOString() } : {}),
  });
  const reusable: Pick<SubscriptionRow, 'id' | 'provider_subscription_id'> | undefined = startAt ? undefined : (
    await pool.query(
      `SELECT id, provider_subscription_id FROM subscriptions
       WHERE user_id = $1 AND status = 'created' AND NOT once AND plan = $6 AND interval = $2 AND currency = $3 AND amount = $4
         AND created_at > now() - $5 * interval '1 millisecond'
       ORDER BY created_at DESC LIMIT 1`,
      [user.id, interval, currency, amount, CHECKOUT_REUSE_MS, plan]
    )
  ).rows[0];
  if (reusable) {
    // Not one already paid for in another tab whose webhook has not landed yet.
    const remote = await upstream(reply, request, () =>
      razorpay<RazorpaySubscription>('GET', `/subscriptions/${reusable.provider_subscription_id}`)
    );
    if (!remote) return reply;
    if (remote.status === 'created') return order(reusable.provider_subscription_id);
    if (STATUS_BY_REMOTE[remote.status] !== 'canceled') {
      return fail(reply, 409, 'already_subscribed', 'Your payment is being confirmed. Refresh this page in a minute.');
    }
    await markCanceled(reusable.id); // expired unpaid: start a new one
  }

  const created = await upstream(reply, request, () =>
    razorpay<RazorpaySubscription>('POST', '/subscriptions', {
      plan_id: planId,
      total_count: TOTAL_COUNT[interval],
      expire_by: Math.floor(Date.now() / 1000) + CHECKOUT_EXPIRY_S,
      customer_notify: 1,
      ...(startAt ? { start_at: startAt } : {}),
      notes: { user_id: user.id },
    })
  );
  if (!created) return reply;
  await pool.query(
    `INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, interval, currency, amount)
     VALUES ($1, 'razorpay', $2, $3, 'created', $4, $5, $6)`,
    [user.id, created.id, plan, interval, currency, amount]
  );
  return order(created.id);
}

async function confirm(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request);
  if (await overMutateLimit(user.id, reply)) return reply;
  const { orderId, paymentId, signature } = (request.body ?? {}) as Record<string, unknown>;
  if (typeof orderId !== 'string' || typeof paymentId !== 'string' || typeof signature !== 'string') {
    return fail(reply, 400, 'invalid_input', 'The payment confirmation is incomplete.');
  }
  const row: SubscriptionRow | undefined = (
    await pool.query(`SELECT * FROM subscriptions WHERE provider_subscription_id = $1 AND user_id = $2`, [orderId, user.id])
  ).rows[0];
  // An order's signature covers order_id|payment_id, a subscription's payment_id|subscription_id.
  const signed = row?.once
    ? verifyOrderSignature(orderId, paymentId, signature)
    : verifyPaymentSignature(paymentId, orderId, signature);
  if (!signed) {
    return fail(reply, 400, 'bad_signature', 'We could not verify this payment. If you were charged, it will be confirmed shortly.');
  }
  if (!row) return fail(reply, 404, 'not_found', 'That payment does not belong to this account.');

  if (row.once) {
    if (row.status === 'created') {
      // The signature proves Razorpay saw this payment; the payment itself says whether it was captured, in full.
      const payment = await upstream(reply, request, () =>
        razorpay<RazorpayPayment>('GET', `/payments/${encodeURIComponent(paymentId)}`)
      );
      if (!payment) return reply;
      if (paysFor(row, payment)) {
        if (await grantOnce(pool, row, payment)) await cancelOtherSubscriptions(user.id, row.id, request.log);
      } else if (payment.status === 'captured') {
        request.log.error({ orderId, paymentId, amount: payment.amount }, 'A one-time payment does not match its order');
      }
      // Authorized but not yet captured: stays pending; the payment.captured webhook grants it.
    }
    return getSessionPayload(user.id);
  }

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
    } else if (remote.status === 'authenticated') {
      await scheduleDowngrade(user.id, row, request.log);
    }
  }
  return getSessionPayload(user.id);
}

/**
 * Cancels at cycle end: Pro stays until the period ends. A cancellation cannot
 * be undone at Razorpay, so there is no resume; the user subscribes again
 * after the end. A past_due one is cancelled now (its period was not paid),
 * which frees the user to check out again straight away.
 */
async function cancel(request: FastifyRequest, reply: FastifyReply) {
  const user = await requireUser(request);
  if (await overMutateLimit(user.id, reply)) return reply;
  const row = await currentRow(user.id);
  if (!row || (row.status !== 'active' && row.status !== 'past_due') || row.cancel_at_period_end) {
    return fail(reply, 400, 'no_subscription', 'There is no active subscription to cancel.');
  }
  const immediately = row.status === 'past_due';
  const ok = await upstream(reply, request, () =>
    razorpay('POST', `/subscriptions/${row.provider_subscription_id}/cancel`, { cancel_at_cycle_end: immediately ? 0 : 1 })
  );
  if (!ok) return reply;
  if (immediately) await markCanceled(row.id);
  else await pool.query(`UPDATE subscriptions SET cancel_at_period_end = TRUE, updated_at = now() WHERE id = $1`, [row.id]);
  return getSessionPayload(user.id);
}

async function invoices(request: FastifyRequest) {
  const user = await requireUser(request);
  const { rows } = await pool.query(
    `SELECT i.id, i.issued_at, i.amount, i.currency, i.status, i.url, (s.plan = 'basic' AND s.once) AS pass
     FROM invoices i LEFT JOIN subscriptions s ON s.id = i.subscription_id WHERE i.user_id = $1 ORDER BY i.issued_at DESC`,
    [user.id]
  );
  // A Pro pass receipt shows the list price, the early-joiner discount and the amount paid (amount).
  // ponytail: the list price is today's, not stored per invoice; store it if LIST_PRICE_PAISE ever changes.
  const list = listPaise() / 100;
  return rows.map((r) => ({
    id: r.id, date: r.issued_at.toISOString(), amount: Number(r.amount), currency: r.currency, status: r.status, url: r.url,
    ...(r.pass && r.currency === 'INR' ? { list_price: list, discount: Math.max(0, list - Number(r.amount)) } : {}),
  }));
}

// subscription.authenticated is left out on purpose: the mandate is set up but
// nothing has been charged, so the row stays 'created' (pending) until
// subscription.activated or .charged.
const STATUS_BY_EVENT: Record<string, SubscriptionRow['status']> = {
  'subscription.activated': 'active',
  'subscription.charged': 'active',
  'subscription.resumed': 'active',
  'subscription.pending': 'past_due',
  'subscription.halted': 'past_due',
  'subscription.paused': 'past_due',
  'subscription.cancelled': 'canceled',
  'subscription.completed': 'canceled',
};

/**
 * The paid period, for UPDATE subscriptions with $2 = new status, $3/$4 = the
 * provider's current_start/current_end. Only active moves it: a halted,
 * paused or cancelled subscription's current_end is a period nobody paid for,
 * so it may end Pro sooner but never later.
 */
const PERIOD_SQL = {
  start: `CASE WHEN $2 = 'active' THEN COALESCE($3, current_period_start) ELSE current_period_start END`,
  end: `CASE WHEN $2 = 'active' THEN COALESCE($4, current_period_end) ELSE LEAST(current_period_end, $4) END`,
};

/** $5/$6/$7: the tier, interval and price of the provider's plan_id (planOf), or NULL to keep them. */
const PLAN_SQL = `plan = COALESCE($5, plan), interval = COALESCE($6, interval), amount = COALESCE($7::int, amount)`;

/** Stores a charged invoice's hosted link. Best effort: invoice.paid carries it too. */
async function fetchInvoiceUrl(invoiceId: string, log: FastifyBaseLogger): Promise<void> {
  try {
    const invoice = await razorpay<{ short_url?: string }>('GET', `/invoices/${invoiceId}`);
    if (invoice.short_url) await pool.query(`UPDATE invoices SET url = $2 WHERE id = $1`, [invoiceId, invoice.short_url]);
  } catch (err) {
    log.warn({ err, invoiceId }, 'Could not fetch a Razorpay invoice link');
  }
}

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
  let refunded: { id: string; provider_subscription_id: string; once: boolean } | null = null;
  let chargedInvoice: string | null = null;
  let authenticated: { id: string; user_id: string | null; plan: PaidPlan } | null = null;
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
    // subscription.updated (a plan changed at Razorpay) carries its own state.
    const status = event.event === 'subscription.updated' ? STATUS_BY_REMOTE[sub?.status] : STATUS_BY_EVENT[event.event];
    const changed = planOf(sub?.plan_id);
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
             WHERE id = $1 RETURNING id, provider_subscription_id, once`,
            [subscriptionId]
          );
          refunded = closed.rows[0] ?? null;
        } else {
          request.log.warn({ paymentId: payment?.id, eventId }, 'Refund for a payment with no recorded invoice');
        }
      }
    } else if ((event.event === 'payment.captured' || event.event === 'order.paid') && typeof payment?.order_id === 'string') {
      // A one-time payment, when the confirm call never arrived. A subscription's charges carry an order id too, but
      // match no once row, so they are left to subscription.charged.
      const row: SubscriptionRow | undefined = (
        await client.query(`SELECT * FROM subscriptions WHERE provider_subscription_id = $1 AND once`, [payment.order_id])
      ).rows[0];
      if (row && paysFor(row, payment)) {
        const userId = await grantOnce(client, row, payment);
        if (userId) activated = { id: row.id, user_id: userId };
      } else if (row) {
        request.log.error({ orderId: payment.order_id, paymentId: payment.id, eventId }, 'A one-time payment does not match its order');
      }
    } else if (event.event === 'subscription.authenticated' && typeof sub?.id === 'string') {
      // Mandate set up, nothing charged: stays pending, but a switch to a lower plan is now scheduled (after COMMIT).
      authenticated = (await client.query(
        `SELECT id, user_id, plan FROM subscriptions WHERE provider_subscription_id = $1 AND status = 'created'`, [sub.id]
      )).rows[0] ?? null;
    } else if (event.event === 'invoice.paid') {
      const invoice = event.payload?.invoice?.entity;
      if (typeof invoice?.id === 'string' && typeof invoice.short_url === 'string') {
        await client.query(`UPDATE invoices SET url = $2 WHERE id = $1`, [invoice.id, invoice.short_url]);
      }
    } else if (status && typeof sub?.id === 'string') {
      // ponytail: applies events in arrival order; Razorpay can deliver out of
      // order (rare). reconcileSubscriptions() below fixes the drift.
      // A canceled row stays closed: a late activated or charged must not
      // reopen it (a refund closed it, say), nor a late cancelled move its end.
      const active = status === 'active';
      const updated = await client.query(
        `UPDATE subscriptions SET status = $2,
           current_period_start = ${PERIOD_SQL.start},
           current_period_end = ${PERIOD_SQL.end},
           cancel_at_period_end = CASE WHEN $2 = 'canceled' THEN TRUE ELSE cancel_at_period_end END,
           ${PLAN_SQL},
           updated_at = now()
         WHERE provider_subscription_id = $1 AND status <> 'canceled'
         RETURNING id, user_id`,
        [sub.id, status, toDate(sub.current_start), toDate(sub.current_end), changed?.plan, changed?.interval, changed?.amount]
      );
      const local = updated.rows[0];
      if (local?.user_id && active) activated = local;
      if (!local) request.log.warn({ subscriptionId: sub.id, eventId }, 'Razorpay webhook for an unknown or closed subscription');
      if (event.event === 'subscription.charged' && typeof payment?.id === 'string') {
        // Recorded on a closed row too: the money moved, and the payment records keep it.
        const invoiceId = payment.invoice_id || payment.id;
        const inserted = await client.query(
          `INSERT INTO invoices (id, user_id, subscription_id, provider, amount, currency, status, url, issued_at, payment_id)
           SELECT $1::text, user_id, id, 'razorpay', $3::numeric, $4::text, 'paid', NULL, COALESCE($5::timestamptz, now()), $6::text
           FROM subscriptions WHERE provider_subscription_id = $2
           ON CONFLICT (id) DO NOTHING`,
          [invoiceId, sub.id, Number(payment.amount) / 100, payment.currency, toDate(payment.created_at), payment.id]
        );
        if (inserted.rowCount && payment.invoice_id) chargedInvoice = payment.invoice_id;
        if (inserted.rowCount && !local) {
          request.log.error({ subscriptionId: sub.id, paymentId: payment.id, eventId }, 'Razorpay charged a closed subscription: refund it');
        }
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  // Not awaited: Razorpay wants a 2xx within 5 seconds, and each of these can take 10.
  const log = request.log;
  if (activated) {
    const { user_id, id } = activated;
    void cancelOtherSubscriptions(user_id, id, log).catch((err) => log.error({ err, userId: user_id }, 'Could not cancel other subscriptions'));
  }
  if (refunded && !refunded.once) {
    // Stops future charges. Best effort: the row is already closed, and a failure here is for a person to finish.
    const subscriptionId = refunded.provider_subscription_id;
    void razorpay('POST', `/subscriptions/${subscriptionId}/cancel`, { cancel_at_cycle_end: 0 })
      .catch((err) => log.error({ err, subscriptionId }, 'Could not cancel a refunded subscription'));
  }
  if (chargedInvoice) void fetchInvoiceUrl(chargedInvoice, log);
  if (authenticated?.user_id) void scheduleDowngrade(authenticated.user_id, authenticated, log);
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
 *
 * One-time rows (once) are not read: an order never renews, and its payment is granted by confirm or the
 * payment.captured / order.paid webhooks.
 */
export async function reconcileSubscriptions(
  log?: FastifyBaseLogger,
  max = 500
): Promise<{ checked: number; updated: number; failed: number }> {
  // An unpaid checkout expires at Razorpay after 30 minutes (expired → canceled
  // below); past two days one is not re-read, so abandoned checkouts cannot
  // crowd paying rows out of the batch. Two days, not one, so a daily cron
  // that drifts still reads each checkout at least once. Checkouts go last.
  const { rows } = await pool.query<SubscriptionRow & { user_deleted: boolean }>(
    `SELECT s.*, u.deleted_at IS NOT NULL AS user_deleted
     FROM subscriptions s LEFT JOIN users u ON u.id = s.user_id
     WHERE s.provider = 'razorpay' AND s.status <> 'canceled' AND NOT s.once
       AND (s.status <> 'created' OR s.created_at > now() - interval '2 days')
     ORDER BY s.status = 'created', s.updated_at ASC LIMIT $1`,
    [max]
  );
  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    // A deleted account's subscription (user gone after the purge, or marked deleted_at and waiting for it) is
    // cancelled, not read: there is no one left to charge for.
    if (!row.user_id || row.user_deleted) {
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
    const changed = planOf(remote.plan_id);
    if (!status) {
      failed++;
      log?.warn({ status: remote.status, subscriptionId: remote.id }, 'Reconcile saw an unknown Razorpay status');
      continue;
    }
    const { rowCount } = await pool.query(
      `UPDATE subscriptions SET status = $2,
         current_period_start = ${PERIOD_SQL.start},
         current_period_end = ${PERIOD_SQL.end},
         cancel_at_period_end = CASE WHEN $2 = 'canceled' THEN TRUE ELSE cancel_at_period_end END,
         ${PLAN_SQL},
         updated_at = now()
       WHERE id = $1
         AND (status <> $2
              OR current_period_start IS DISTINCT FROM ${PERIOD_SQL.start}
              OR current_period_end IS DISTINCT FROM ${PERIOD_SQL.end}
              OR plan IS DISTINCT FROM COALESCE($5, plan) OR interval IS DISTINCT FROM COALESCE($6, interval))`,
      [row.id, status, toDate(remote.current_start), toDate(remote.current_end), changed?.plan, changed?.interval, changed?.amount]
    );
    if (remote.status === 'authenticated' && row.status === 'created') await scheduleDowngrade(row.user_id, row, log);
    if (rowCount) {
      updated++;
      log?.info({ subscriptionId: remote.id, from: row.status, to: status }, 'Reconcile corrected a subscription');
      if (status === 'active' && row.status !== 'active') await cancelOtherSubscriptions(row.user_id, row.id, log);
    }
  }
  if (rows.length) log?.info({ checked: rows.length, updated, failed }, 'Subscription reconcile finished');
  return { checked: rows.length, updated, failed };
}

/** planCatalogue() with the one-time Pro pass at today's price (early-joiner or list). */
async function currentCatalogue() {
  const { rupees } = await currentPrice();
  return planCatalogue().map((p) => (p.plan === 'basic' && p.interval === 'month' ? { ...p, amount: rupees } : p));
}

export async function billingRoutes(app: FastifyInstance) {
  app.post('/v1/billing/checkout', checkout);
  app.post('/v1/billing/change-plan', changePlan);
  app.post('/v1/billing/confirm', confirm);
  app.post('/v1/billing/subscription/cancel', cancel);
  app.get('/v1/billing/invoices', invoices);
  // Public: the pricing page reads it signed out. A web client that gets 404 (an older API) offers monthly only.
  // credits: each plan's AI credits a month; weights: what one call of each kind spends. free_credits: Free's
  // credits again, for older web builds.
  app.get('/v1/billing/plans', async () => ({
    plans: await currentCatalogue(),
    credits: { free: planCredits('free'), basic: planCredits('basic'), pro: planCredits('pro') },
    weights: creditWeights(),
    free_credits: planCredits('free'),
  }));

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
