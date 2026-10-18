import { pool } from '../db';
import { getSubscription } from './billing';
import type { Feature, PlanId, Usage } from './session';

const PLAN_CREDITS: Record<PlanId, number> = { free: 0, pro: 500 }; // free: see freeMonthlyCredits()
const PLAN_FEATURES: Record<PlanId, Feature[]> = {
  free: [],
  pro: ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor'],
};

/**
 * FREE_MONTHLY_CREDITS (default 10): a Free account's credits per calendar month (UTC). 0 turns the free allowance
 * off, and Free answers 403 upgrade_required again. Read at call time.
 */
export function freeMonthlyCredits(): number {
  const n = Number(process.env.FREE_MONTHLY_CREDITS);
  return process.env.FREE_MONTHLY_CREDITS && Number.isInteger(n) && n >= 0 ? n : 10;
}

/**
 * Contract section 7, the server's single definition. `included`: the account's credits this period; a Free
 * account with a free allowance gets the metered AI features. Background matching passes no `included`, so it
 * stays Pro-only.
 */
export const entitlementsFor = (plan: PlanId, included = 0): Feature[] =>
  [...(PLAN_FEATURES[plan === 'free' && included > 0 ? 'pro' : plan] ?? [])];

function addMonths(d: Date, n: number): Date {
  const r = new Date(d);
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  const daysInMonth = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, daysInMonth));
  return r;
}

/**
 * The monthly credit period containing `now`, anchored on the subscription's
 * period end (a 3-month plan gets 500 each month, ending on the same day of
 * the month). Without a period end, the calendar month (UTC).
 */
export function creditPeriod(periodEnd: Date | null, now = new Date()): { start: Date; end: Date } {
  if (!periodEnd) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { start, end: addMonths(start, 1) };
  }
  let k = 0;
  while (addMonths(periodEnd, k - 1) > now) k--;   // step back to the month containing now
  while (addMonths(periodEnd, k) <= now) k++;      // or forward, during a grace period
  return { start: addMonths(periodEnd, k - 1), end: addMonths(periodEnd, k) };
}

export interface Account { plan: PlanId; included: number; periodStart: Date | null; resetsAt: string | null }

export async function accountFor(userId: string): Promise<Account> {
  const sub = await getSubscription(userId);
  const plan = sub.plan; // billing already applies the status rules of section 7
  const included = plan === 'free' ? freeMonthlyCredits() : PLAN_CREDITS[plan];
  if (included <= 0) return { plan, included: 0, periodStart: null, resetsAt: null };
  // Free: the calendar month (UTC), resetting on the 1st.
  const { start, end } = creditPeriod(plan === 'pro' && sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null);
  return { plan, included, periodStart: start, resetsAt: end.toISOString() };
}

async function usedIn(userId: string, periodStart: Date): Promise<number> {
  const { rows } = await pool.query(
    'SELECT credits_used FROM ai_credit_usage WHERE user_id = $1 AND period_start = $2',
    [userId, periodStart]
  );
  return rows[0]?.credits_used ?? 0;
}

export async function getUsage(userId: string, account?: Account): Promise<Usage> {
  const a = account ?? (await accountFor(userId));
  const creditsUsed = a.periodStart ? await usedIn(userId, a.periodStart) : 0;
  return { creditsIncluded: a.included, creditsUsed, resetsAt: a.resetsAt };
}

/**
 * Takes `n` credits for `requestId`, or nothing. One statement: the upsert's
 * WHERE is re-checked against the locked row, so concurrent reserves can never
 * push credits_used past the allowance. The ledger insert in the same
 * statement makes a repeated request id fail the whole statement (unique
 * violation), so a retry never charges twice.
 */
export async function reserve(userId: string, n: number, requestId: string, account?: Account): Promise<boolean> {
  const a = account ?? (await accountFor(userId));
  if (!a.periodStart || n <= 0) return false;
  try {
    const { rowCount } = await pool.query(
      `WITH c AS (
         INSERT INTO ai_credit_usage AS u (user_id, period_start, credits_used)
         SELECT $1::uuid, $2::timestamptz, $3::int WHERE $3::int <= $4::int
         ON CONFLICT (user_id, period_start) DO UPDATE
           SET credits_used = u.credits_used + EXCLUDED.credits_used
           WHERE u.credits_used + EXCLUDED.credits_used <= $4::int
         RETURNING credits_used
       )
       INSERT INTO credit_ledger (request_id, user_id, period_start, delta, reason)
       SELECT $5::uuid, $1::uuid, $2::timestamptz, $3::int, 'reserve' FROM c`,
      [userId, a.periodStart, n, a.included, requestId]
    );
    return rowCount === 1;
  } catch (err: any) {
    if (err?.code === '23505') return true; // already reserved under this request id
    throw err;
  }
}

/** Returns `n` (default: all) of a request's reserved credits. At most once per request id. */
export async function refund(requestId: string, n?: number): Promise<void> {
  if (n !== undefined && n <= 0) return;
  await pool.query(
    `WITH r AS (
       INSERT INTO credit_ledger (request_id, user_id, period_start, delta, reason)
       SELECT request_id, user_id, period_start, -LEAST(COALESCE($2::int, delta), delta), 'refund'
       FROM credit_ledger WHERE request_id = $1::uuid AND reason = 'reserve'
       ON CONFLICT (request_id, reason) DO NOTHING
       RETURNING user_id, period_start, delta
     )
     UPDATE ai_credit_usage u SET credits_used = GREATEST(u.credits_used + r.delta, 0)
     FROM r WHERE u.user_id = r.user_id AND u.period_start = r.period_start`,
    [requestId, n ?? null]
  );
}
