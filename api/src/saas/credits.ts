import { pool } from '../db';
import { getSubscription } from './billing';
import { envLimits } from './caps';
import type { Feature, PlanId, Usage } from './session';

/**
 * Per-feature monthly allowances, what a plan sells (the daily caps, token caps and budget pause of src/saas/caps.ts
 * are extra safety under them). One unit is one job scored (evaluate), one draft (cover letter, cold email or tailored
 * resume), one AI answer (a draft-answer call, or an autofill-map call that reaches the model) or one resume import.
 * Free: per calendar month (UTC). Pro: per billing month. Env AI_MONTHLY_FREE / AI_MONTHLY_PAID (JSON) merge over these.
 */
export type Allowance = 'evaluate' | 'draft' | 'answer' | 'resume_import';
export const ALLOWANCES: Allowance[] = ['evaluate', 'draft', 'answer', 'resume_import'];
const MONTHLY_DEFAULTS: Record<PlanId, Record<Allowance, number>> = {
  free: { evaluate: 30, draft: 3, answer: 10, resume_import: 2 },
  pro: { evaluate: 600, draft: 60, answer: 500, resume_import: 10 },
};
export const monthlyAllowances = (plan: PlanId) =>
  envLimits(plan === 'pro' ? 'AI_MONTHLY_PAID' : 'AI_MONTHLY_FREE', MONTHLY_DEFAULTS[plan]);

/** ai_requests.feature (and entitlement) -> the allowance it spends. background_match spends none. */
export const ALLOWANCE_OF: Record<string, Allowance> = {
  ai_evaluate: 'evaluate', ai_drafts: 'draft', ai_tailor: 'draft', ai_resume_import: 'resume_import',
  draft_answer: 'answer', autofill_map: 'answer',
};

const PLAN_FEATURES: Record<PlanId, Feature[]> = {
  free: [],
  pro: ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor'],
};

/**
 * Contract section 7, the server's single definition. With `limits` (the account's allowances) every plan gets each
 * metered feature whose allowance is above 0, so AI_MONTHLY_FREE='{"draft":0}' takes drafts off Free (403
 * upgrade_required). Without, the plan alone: background matching passes none, so it stays Pro-only.
 */
export const entitlementsFor = (plan: PlanId, limits?: Record<Allowance, number>): Feature[] =>
  limits ? PLAN_FEATURES.pro.filter((f) => limits[ALLOWANCE_OF[f]] > 0) : [...PLAN_FEATURES[plan]];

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

export interface Account {
  plan: PlanId; limits: Record<Allowance, number>; periodStart: Date; resetsAt: string;
  /** Sum of the limits: what older web builds show as "credits". */
  included: number;
}

export async function accountFor(userId: string): Promise<Account> {
  const sub = await getSubscription(userId);
  const plan = sub.plan; // billing already applies the status rules of section 7
  const limits = monthlyAllowances(plan);
  // Free: the calendar month (UTC), resetting on the 1st.
  const { start, end } = creditPeriod(plan === 'pro' && sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null);
  const included = ALLOWANCES.reduce((n, f) => n + limits[f], 0);
  return { plan, limits, included, periodStart: start, resetsAt: end.toISOString() };
}

/**
 * The session's usage. creditsIncluded / creditsUsed / resetsAt are the pre-allowance shape, kept for older web
 * builds: the sums over every allowance.
 */
export async function getUsage(userId: string, account?: Account): Promise<Usage> {
  const a = account ?? (await accountFor(userId));
  const { rows } = await pool.query(
    'SELECT feature, used FROM ai_allowance_usage WHERE user_id = $1 AND period_start = $2', [userId, a.periodStart]
  );
  const used = Object.fromEntries(rows.map((r) => [r.feature, r.used]));
  const features = Object.fromEntries(ALLOWANCES.map((f) => [f, { used: used[f] ?? 0, limit: a.limits[f] }])) as Usage['features'];
  return {
    period_start: a.periodStart.toISOString(), resets_at: a.resetsAt, features,
    creditsIncluded: a.included, creditsUsed: ALLOWANCES.reduce((n, f) => n + features[f].used, 0), resetsAt: a.resetsAt,
  };
}

/**
 * Takes `n` of `feature`'s allowance, or nothing: returns what is used after, or null when it would pass the limit.
 * One statement: the upsert's WHERE is re-checked against the locked row, so concurrent reserves never overspend.
 */
export async function reserve(userId: string, feature: Allowance, n: number, account?: Account): Promise<number | null> {
  const a = account ?? (await accountFor(userId));
  if (n <= 0) return null;
  const { rows } = await pool.query(
    `INSERT INTO ai_allowance_usage AS u (user_id, period_start, feature, used)
     SELECT $1::uuid, $2::timestamptz, $3, $4::int WHERE $4::int <= $5::int
     ON CONFLICT (user_id, period_start, feature) DO UPDATE
       SET used = u.used + EXCLUDED.used WHERE u.used + EXCLUDED.used <= $5::int
     RETURNING used`,
    [userId, a.periodStart, feature, n, a.limits[feature]]
  );
  return rows[0]?.used ?? null;
}

/** Gives back `n` of a reserve() in the same period. Returns what is used after. Callers refund at most once. */
export async function refund(userId: string, feature: Allowance, n: number, account: Account): Promise<number> {
  const { rows } = await pool.query(
    `UPDATE ai_allowance_usage SET used = GREATEST(used - $4::int, 0)
     WHERE user_id = $1 AND period_start = $2 AND feature = $3 RETURNING used`,
    [userId, account.periodStart, feature, Math.max(0, n)]
  );
  return rows[0]?.used ?? 0;
}
