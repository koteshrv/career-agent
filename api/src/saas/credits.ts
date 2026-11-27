import { pool } from '../db';
import { SELFHOST } from '../selfhost/env';
import { getSubscription } from './billing';
import type { Feature, PlanId, Usage } from './session';

/**
 * One weighted pool of AI credits a month, what a plan sells (the daily caps, token caps and budget pause of
 * src/saas/caps.ts are extra safety under it). Free: AI_CREDITS_FREE (10) per calendar month (UTC).
 * Pro: CREDITS_PRO (200) per billing month, stored on the pass at checkout (subscriptions.credits); a pass bought earlier has none stored and
 * keeps what it was sold with (Pro 400, Plus 200). Each kind of call spends its weight (AI_CREDIT_WEIGHTS, JSON merged over
 * the defaults): a single-job evaluation 0.5, a bulk evaluation (2..20 jobs in one call) 2 flat per call, a cover letter or cold
 * email 0.5, a tailored resume 3 (its AI chat turns, POST /v1/ai/resume-chat, are then free), a resume import 0.5, an extension answer (draft-answer, or an autofill-map call that
 * reaches the model) 0.25. Usage is stored in quarter-credits, so
 * weights are multiples of 0.25. Env is read at call time.
 */
export type CreditKind = 'evaluate' | 'evaluate_bulk' | 'draft' | 'tailor' | 'resume_import' | 'answer';
const WEIGHT_DEFAULTS: Record<CreditKind, number> = { evaluate: 0.5, evaluate_bulk: 2, draft: 0.5, tailor: 3, resume_import: 0.5, answer: 0.25 };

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

/**
 * AI credits a month: THE constants (the price is PASS in pricing.ts). Free 10; Pro 200, the one plan on sale: a new
 * pass stores it on its row (subscriptions.credits), so changing it later never touches a pass already sold.
 * The LEGACY ones are what rows without a stored value (bought before) keep until they end: Pro 400, Plus 200.
 * Free and the legacy values can be overridden by the env name(s) listed (read at call time); CREDITS_PRO cannot.
 */
export const CREDITS_FREE = 10;
export const CREDITS_PRO = 200;
export const CREDITS_PRO_LEGACY = 400;
export const CREDITS_PLUS_LEGACY = 200;
const CREDITS: Record<PlanId, [string[], number]> & { basic?: [string[], number] } = {
  free: [['AI_CREDITS_FREE'], CREDITS_FREE],
  plus: [['AI_CREDITS_PLUS'], CREDITS_PLUS_LEGACY],
  pro: [['AI_CREDITS_PRO', 'AI_CREDITS_BASIC'], CREDITS_PRO_LEGACY],
  basic: [['AI_CREDITS_PRO', 'AI_CREDITS_BASIC'], CREDITS_PRO_LEGACY],
};
/** The pool of a pass: what its row stored, else (a pass bought before) the legacy value of its plan. Free: its own. */
export function planCredits(plan: PlanId | 'basic', stored?: number | null): number {
  if (stored != null && plan !== 'free') return stored;
  const [names, fallback] = CREDITS[plan] ?? CREDITS.pro;
  const raw = names.map((k) => process.env[k]).find((v) => v);
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** ai_requests.feature (and entitlement) -> what it spends. background_match and resume_chat spend nothing. */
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
 * the plan alone: background matching passes none, so it stays paid-only. Pro additionally gets instant_alerts.
 */
export const entitlementsFor = (plan: PlanId | 'basic', credits?: number): Feature[] => {
  const hasAi = credits === undefined ? plan !== 'free' : credits > 0;
  const features: Feature[] = hasAi ? [...PLAN_FEATURES] : [];
  if (plan === 'pro' || plan === 'basic') features.push('instant_alerts');
  return features;
};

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

export const SELFHOST_CREDITS = 1_000_000;

export async function accountFor(userId: string): Promise<Account> {
  const sub = await getSubscription(userId);
  const plan = sub.plan; // billing already applies the status rules of section 7
  // Free: the calendar month (UTC), resetting on the 1st.
  const { start, end } = creditPeriod(plan !== 'free' && sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null);
  // Self-host: the user's own AI provider pays, so the pool is effectively unlimited (and meter() reserves nothing).
  return { plan, included: SELFHOST ? SELFHOST_CREDITS : planCredits(plan, sub.credits), periodStart: start, resetsAt: end.toISOString() };
}

/** Quarter-credits used this period. */
export async function usedQuarters(userId: string, a: Account): Promise<number> {
  const { rows } = await pool.query(
    'SELECT quarters FROM ai_credits_used WHERE user_id = $1 AND period_start = $2', [userId, a.periodStart]
  );
  return rows[0]?.quarters ?? 0;
}

/** Unexpired bonus quarter-credits left (referrals, src/saas/referrals.ts) and the earliest expiry among them. */
export async function bonusLeft(userId: string): Promise<{ q: number; expiresAt: string | null }> {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(quarters - used_quarters), 0)::int AS q, MIN(expires_at) AS exp FROM ai_bonus_credits
     WHERE user_id = $1 AND expires_at > NOW() AND used_quarters < quarters`, [userId]
  );
  return { q: rows[0].q, expiresAt: rows[0].exp ? new Date(rows[0].exp).toISOString() : null };
}

/** Quarter-credits that can still be spent: what is left of this period's pool plus the bonus. */
export async function leftQuarters(userId: string, a: Account): Promise<number> {
  const [used, bonus] = await Promise.all([usedQuarters(userId, a), bonusLeft(userId)]);
  return Math.max(0, a.included * 4 - used) + bonus.q;
}

/**
 * The session's usage. creditsIncluded / creditsUsed / resetsAt are the shape older web builds read. credits.bonus:
 * bonus credits left on top of the pool (they do not reset), expiring from credits.bonus_expires_at.
 */
export async function getUsage(userId: string, account?: Account): Promise<Usage> {
  const a = account ?? (await accountFor(userId));
  const [usedQ, bonus] = await Promise.all([usedQuarters(userId, a), bonusLeft(userId)]);
  const used = usedQ / 4;
  return {
    period_start: a.periodStart.toISOString(), resets_at: a.resetsAt,
    credits: { used, limit: a.included, bonus: bonus.q / 4, bonus_expires_at: bonus.expiresAt }, weights: creditWeights(),
    creditsIncluded: a.included, creditsUsed: used, resetsAt: a.resetsAt,
  };
}

/** Where a reserve() took its quarters from, so a refund can put them back. */
export interface Reservation { monthlyQ: number; bonus: { id: string; q: number }[] }

/**
 * Takes `q` quarter-credits, or nothing: this period's pool first, then bonus credits, earliest expiry first.
 * Returns where they came from, or null when the pool and the bonus together fall short. The period row is locked
 * for the transaction, so concurrent reserves of one account queue and never overspend.
 */
export async function reserve(userId: string, q: number, a: Account): Promise<Reservation | null> {
  if (SELFHOST) return { monthlyQ: 0, bonus: [] }; // nothing is deducted on a self-host install
  if (q <= 0) return null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO ai_credits_used AS u (user_id, period_start, quarters) VALUES ($1, $2, 0)
       ON CONFLICT (user_id, period_start) DO UPDATE SET quarters = u.quarters RETURNING quarters`,
      [userId, a.periodStart]
    );
    const monthlyQ = Math.min(q, Math.max(0, a.included * 4 - rows[0].quarters));
    let need = q - monthlyQ;
    const bonus: Reservation['bonus'] = [];
    if (need > 0) {
      const left = await client.query(
        `SELECT id, quarters - used_quarters AS left FROM ai_bonus_credits
         WHERE user_id = $1 AND expires_at > NOW() AND used_quarters < quarters ORDER BY expires_at, id FOR UPDATE`,
        [userId]
      );
      for (const b of left.rows) {
        if (need === 0) break;
        const take = Math.min(need, b.left);
        bonus.push({ id: b.id, q: take });
        need -= take;
      }
      if (need > 0) {
        await client.query('ROLLBACK');
        return null;
      }
      for (const b of bonus) {
        await client.query('UPDATE ai_bonus_credits SET used_quarters = used_quarters + $2 WHERE id = $1', [b.id, b.q]);
      }
    }
    await client.query(
      'UPDATE ai_credits_used SET quarters = quarters + $3 WHERE user_id = $1 AND period_start = $2',
      [userId, a.periodStart, monthlyQ]
    );
    await client.query('COMMIT');
    return { monthlyQ, bonus };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Gives back up to `q` quarters of reservation `r` to where they came from: the bonus first (the last taken), then
 * the pool. Shrinks `r`, so refunding it twice never returns more than it took.
 */
export async function refund(userId: string, q: number, a: Account, r: Reservation): Promise<void> {
  let left = Math.max(0, q);
  for (const b of [...r.bonus].reverse()) {
    const back = Math.min(left, b.q);
    if (back === 0) continue;
    await pool.query('UPDATE ai_bonus_credits SET used_quarters = GREATEST(used_quarters - $2, 0) WHERE id = $1', [b.id, back]);
    b.q -= back;
    left -= back;
  }
  const back = Math.min(left, r.monthlyQ);
  if (back > 0) {
    await pool.query(
      `UPDATE ai_credits_used SET quarters = GREATEST(quarters - $3::int, 0) WHERE user_id = $1 AND period_start = $2`,
      [userId, a.periodStart, back]
    );
    r.monthlyQ -= back;
  }
}
