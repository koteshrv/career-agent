import { pool } from '../db';
import { getSubscription } from './billing';
import type { Feature, PlanId, Usage } from './session';

/**
 * One weighted pool of AI credits a month, what a plan sells (the daily caps, token caps and budget pause of
 * src/saas/caps.ts are extra safety under it). Free: AI_CREDITS_FREE (10) per calendar month (UTC).
 * Basic: AI_CREDITS_BASIC (400) and Pro: AI_CREDITS_PAID (1,000), per billing month. Each kind of call spends its weight (AI_CREDIT_WEIGHTS, JSON merged over
 * the defaults): a job scored 1, a cover letter or cold email 1, a tailored resume 2, a resume import 1, an extension
 * answer (draft-answer, or an autofill-map call that reaches the model) 0.25. Usage is stored in quarter-credits, so
 * weights are multiples of 0.25. Env is read at call time.
 */
export type CreditKind = 'evaluate' | 'draft' | 'tailor' | 'resume_import' | 'answer';
const WEIGHT_DEFAULTS: Record<CreditKind, number> = { evaluate: 1, draft: 1, tailor: 2, resume_import: 1, answer: 0.25 };

/** The weights, in credits. An override that is not a multiple of 0.25 (or not >= 0) keeps the default. */
export function creditWeights(): Record<CreditKind, number> {
  let override: Record<string, unknown> = {};
  try {
    override = JSON.parse(process.env.AI_CREDIT_WEIGHTS || '{}') ?? {};
  } catch { /* a malformed override keeps the defaults */ }
  const out = { ...WEIGHT_DEFAULTS };
  for (const k of Object.keys(out) as CreditKind[]) {
    const v = Number(override[k]);
    if (override[k] !== undefined && v >= 0 && Number.isInteger(v * 4)) out[k] = v;
  }
  return out;
}

/** A plan's credits a month (an integer >= 0). */
const CREDITS: Record<PlanId, [string, number]> = {
  free: ['AI_CREDITS_FREE', 10], basic: ['AI_CREDITS_BASIC', 400], pro: ['AI_CREDITS_PAID', 1000],
};
export function planCredits(plan: PlanId): number {
  const [name, fallback] = CREDITS[plan];
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** ai_requests.feature (and entitlement) -> what it spends. background_match spends nothing. */
export const KIND_OF: Record<string, CreditKind> = {
  ai_evaluate: 'evaluate', ai_drafts: 'draft', ai_tailor: 'tailor', ai_resume_import: 'resume_import',
  draft_answer: 'answer', autofill_map: 'answer',
};

/** Quarter-credits for `n` calls of `kind`. */
export const quarters = (kind: CreditKind | undefined, n: number) => (kind ? Math.round(creditWeights()[kind] * 4) * n : 0);

const PLAN_FEATURES: Feature[] = ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor'];

/**
 * Contract section 7, the server's single definition. With `credits` (the account's monthly credits) every plan gets
 * the metered features while it has a pool, so AI_CREDITS_FREE=0 takes AI off Free (403 upgrade_required). Without,
 * the plan alone: background matching passes none, so it stays Pro-only (not Basic).
 */
export const entitlementsFor = (plan: PlanId, credits?: number): Feature[] =>
  (credits === undefined ? plan === 'pro' : credits > 0) ? [...PLAN_FEATURES] : [];

export function addMonths(d: Date, n: number): Date {
  const r = new Date(d);
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  const daysInMonth = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, daysInMonth));
  return r;
}

/**
 * The monthly credit period containing `now`, anchored on the subscription's period end (a 3-month plan, recurring
 * or one-time, gets its credits each month, ending on the same day of the month). Without a period end, the calendar
 * month (UTC).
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

export interface Account {
  plan: PlanId; periodStart: Date; resetsAt: string;
  /** Credits this period. */
  included: number;
}

export async function accountFor(userId: string): Promise<Account> {
  const sub = await getSubscription(userId);
  const plan = sub.plan; // billing already applies the status rules of section 7
  // Free: the calendar month (UTC), resetting on the 1st.
  const { start, end } = creditPeriod(plan !== 'free' && sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null);
  return { plan, included: planCredits(plan), periodStart: start, resetsAt: end.toISOString() };
}

/** Quarter-credits used this period. */
export async function usedQuarters(userId: string, a: Account): Promise<number> {
  const { rows } = await pool.query(
    'SELECT quarters FROM ai_credits_used WHERE user_id = $1 AND period_start = $2', [userId, a.periodStart]
  );
  return rows[0]?.quarters ?? 0;
}

/** The session's usage. creditsIncluded / creditsUsed / resetsAt are the shape older web builds read. */
export async function getUsage(userId: string, account?: Account): Promise<Usage> {
  const a = account ?? (await accountFor(userId));
  const used = (await usedQuarters(userId, a)) / 4;
  return {
    period_start: a.periodStart.toISOString(), resets_at: a.resetsAt,
    credits: { used, limit: a.included }, weights: creditWeights(),
    creditsIncluded: a.included, creditsUsed: used, resetsAt: a.resetsAt,
  };
}

/**
 * Takes `q` quarter-credits, or nothing: returns the quarters used after, or null when it would pass the limit.
 * One statement: the upsert's WHERE is re-checked against the locked row, so concurrent reserves never overspend.
 */
export async function reserve(userId: string, q: number, a: Account): Promise<number | null> {
  if (q <= 0) return null;
  const { rows } = await pool.query(
    `INSERT INTO ai_credits_used AS u (user_id, period_start, quarters)
     SELECT $1::uuid, $2::timestamptz, $3::int WHERE $3::int <= $4::int
     ON CONFLICT (user_id, period_start) DO UPDATE
       SET quarters = u.quarters + EXCLUDED.quarters WHERE u.quarters + EXCLUDED.quarters <= $4::int
     RETURNING quarters`,
    [userId, a.periodStart, q, a.included * 4]
  );
  return rows[0]?.quarters ?? null;
}

/** Gives back `q` quarters of a reserve() in the same period. Returns the quarters used after. Callers refund at most once. */
export async function refund(userId: string, q: number, a: Account): Promise<number> {
  const { rows } = await pool.query(
    `UPDATE ai_credits_used SET quarters = GREATEST(quarters - $3::int, 0)
     WHERE user_id = $1 AND period_start = $2 RETURNING quarters`,
    [userId, a.periodStart, Math.max(0, q)]
  );
  return rows[0]?.quarters ?? 0;
}
