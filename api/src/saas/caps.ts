import type { FastifyBaseLogger, FastifyReply } from 'fastify';
import { pool } from '../db';
import { notifyAdmins } from '../notify';
import { incrementCounter, redis } from '../redis';
import { secondsToUtcMidnight } from '../quota';
import type { PlanId } from './session';

/**
 * Layered AI limits on every plan, checked just before a model call (so a cache hit is never counted). They are safety
 * limits under the per-feature monthly allowances of src/saas/credits.ts, which are what a plan sells:
 *   1. global: today's estimated spend (ai_requests.cost_usd) against AI_DAILY_BUDGET_USD. Over it, only paid users'
 *      manual actions still run; over twice it, nothing does. 503 { code: 'ai_paused' }, and one admin alert per level per day.
 *   2. per user per minute: AI_RPM_USER (Redis window).
 *   3. per user per UTC day, per feature: AI_DAILY_FREE / AI_DAILY_PAID (JSON, merged over the defaults below),
 *      counted from ai_requests rows with status 'ok'.
 *   4. per user per UTC month: AI_MONTHLY_TOKENS_FREE / AI_MONTHLY_TOKENS_PAID, tokens in + out from ai_requests (free default 1.5M, paid 10M: sized for a full month of credits, see tests)
 *      (the background matcher has its own allowance and is not counted here, only in the global budget).
 * 2-4 answer 429 { code: 'ai_limit', scope: 'minute' | 'day' | 'month', resets_at }.
 * Embeddings (src/saas/embed.ts) are logged as feature 'embed' with no user: they count toward 1 only, and the
 * embedding cron has its own daily cap, embedDailyMax() jobs (EMBED_DAILY_MAX, default 50,000). With
 * EMBED_BUDGET_EXEMPT=true (free-tier keys) embedding is not checked against 1 and logs no cost, so a ~100k-job backfill
 * (~$9 at paid rates) cannot pause matching and the other AI features.
 * Env is read at call time, like src/saas/ai.ts.
 */
export type CapFeature = 'score' | 'draft' | 'tailor' | 'resume_import' | 'autofill_map';
export const CAP_FEATURES: CapFeature[] = ['score', 'draft', 'tailor', 'resume_import', 'autofill_map'];

/** ai_requests.feature -> the cap it counts against. background_match counts against none. */
const LOGGED: Record<string, CapFeature> = {
  ai_evaluate: 'score', ai_drafts: 'draft', draft_answer: 'autofill_map', ai_tailor: 'tailor',
  ai_resume_import: 'resume_import', autofill_map: 'autofill_map',
};
const loggedAs = (f: CapFeature) => Object.keys(LOGGED).filter((k) => LOGGED[k] === f);

const DAILY_DEFAULTS: Record<'free' | 'paid', Record<CapFeature, number>> = {
  free: { score: 20, draft: 10, tailor: 5, resume_import: 5, autofill_map: 30 },
  paid: { score: 100, draft: 50, tailor: 25, resume_import: 15, autofill_map: 300 },
};
/** What one count of a daily cap is. Every cap counts calls (ai_requests rows): a 20-job bulk evaluation is 1 'score'. */
export const CAP_UNITS: Record<CapFeature, 'calls' | 'jobs'> = {
  score: 'calls', draft: 'calls', tailor: 'calls', resume_import: 'calls', autofill_map: 'calls',
};

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** `defaults`, with the integer >= 0 values of the JSON object in env `name` merged over them. Read at call time. */
export function envLimits<K extends string>(name: string, defaults: Record<K, number>): Record<K, number> {
  let override: Record<string, unknown> = {};
  try {
    override = JSON.parse(process.env[name] || '{}');
  } catch { /* a malformed override keeps the defaults */ }
  const out = { ...defaults };
  for (const f of Object.keys(defaults) as K[]) {
    const v = Number(override?.[f]);
    if (override?.[f] !== undefined && Number.isInteger(v) && v >= 0) out[f] = v;
  }
  return out;
}

const daily = (tier: 'free' | 'paid') => envLimits(tier === 'free' ? 'AI_DAILY_FREE' : 'AI_DAILY_PAID', DAILY_DEFAULTS[tier]);

export function limitsFor(plan: PlanId) {
  const tier = plan === 'free' ? 'free' : 'paid'; // Basic pays: its 400 credits need the paid safety caps
  return {
    rpm: num('AI_RPM_USER', 10),
    daily: daily(tier),
    month_tokens: num(tier === 'paid' ? 'AI_MONTHLY_TOKENS_PAID' : 'AI_MONTHLY_TOKENS_FREE', tier === 'paid' ? 10_000_000 : 1_500_000),
  };
}

// ---------------------------------------------------------------- prices and spend

/**
 * USD per 1M tokens [in, out], text, paid tier standard (https://ai.google.dev/gemini-api/docs/pricing, October 2026).
 * Gemma has no paid tier: free of charge. Unknown models are priced as the dearest listed, so the budget errs safe.
 */
const PRICES: Record<string, [number, number]> = {
  'gemini-3.5-flash-lite': [0.3, 2.5],
  'gemini-3.1-flash-lite': [0.25, 1.5],
  'gemini-3-flash-preview': [0.5, 3],
  'gemini-2.5-flash-lite': [0.1, 0.4],
  'gemini-2.5-flash': [0.3, 2.5],
  'gemma-4-26b-a4b-it': [0, 0],
  'gemma-4-31b-it': [0, 0],
  // Embeddings: input only (paid tier, text, standard; batch mode would be half).
  'gemini-embedding-2': [0.2, 0],
  'gemini-embedding-001': [0.15, 0],
};
const UNKNOWN_PRICE: [number, number] = [0.5, 3];
/** Thought tokens are billed as output tokens. */
export function costUsd(model: string | null | undefined, tokensIn: number, tokensOut: number, thoughtTokens = 0): number {
  const [i, o] = PRICES[model ?? ''] ?? UNKNOWN_PRICE;
  return (tokensIn * i + (tokensOut + thoughtTokens) * o) / 1e6;
}

export const embedDailyMax = () => num('EMBED_DAILY_MAX', 50_000);
/** EMBED_BUDGET_EXEMPT=true: embedding is free-tier (no billed spend), so it neither stops on nor counts toward AI_DAILY_BUDGET_USD. */
export const embedBudgetExempt = () => process.env.EMBED_BUDGET_EXEMPT === 'true';

export const DAY_START = `date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
const MONTH_START = `date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;

export async function spendToday(): Promise<number> {
  const { rows } = await pool.query(`SELECT COALESCE(SUM(cost_usd), 0)::float AS usd FROM ai_requests WHERE created_at >= ${DAY_START}`);
  return rows[0].usd;
}

/**
 * Whether the global budget stops this call. `paidManual`: a paid user's own request (not the cron, not Free).
 * Alerts the admins once per UTC day per level. Fails open: a database error here is not a reason to pause AI.
 */
export async function aiPaused(paidManual: boolean, log: FastifyBaseLogger): Promise<boolean> {
  const budget = num('AI_DAILY_BUDGET_USD', 10);
  const spent = await spendToday().catch(() => 0);
  const level = spent >= 2 * budget ? 'hard' : spent >= budget ? 'soft' : null;
  if (!level) return false;
  const day = new Date().toISOString().slice(0, 10);
  const first = await redis.set(`ai-paused-alert:${level}:${day}`, '1', 'EX', secondsToUtcMidnight(), 'NX').catch(() => null);
  if (first === 'OK') {
    log.warn({ spent, budget, level }, 'AI daily budget reached');
    await notifyAdmins(
      level === 'hard'
        ? `AI paused for everyone: today's estimated spend $${spent.toFixed(2)} is over twice the $${budget} daily budget.`
        : `AI paused for Free users and background matching: today's estimated spend $${spent.toFixed(2)} passed the $${budget} daily budget.`,
      log
    );
  }
  return level === 'hard' || !paidManual;
}

// ---------------------------------------------------------------- per-user usage

export async function usageToday(userId: string): Promise<Record<CapFeature, number>> {
  const { rows } = await pool.query(
    `SELECT feature, COUNT(*)::int AS n FROM ai_requests WHERE user_id = $1 AND status = 'ok' AND created_at >= ${DAY_START} GROUP BY feature`,
    [userId]
  );
  const out = Object.fromEntries(CAP_FEATURES.map((f) => [f, 0])) as Record<CapFeature, number>;
  for (const r of rows) if (LOGGED[r.feature]) out[LOGGED[r.feature]] += r.n;
  return out;
}

export async function monthTokens(userId: string): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0)::bigint AS n FROM ai_requests
     WHERE user_id = $1 AND feature <> 'background_match' AND created_at >= ${MONTH_START}`,
    [userId]
  );
  return Number(rows[0].n);
}

const nextUtc = (months: number, days: number) => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + months, months ? 1 : n.getUTCDate() + days)).toISOString();
};
export const nextUtcDay = () => nextUtc(0, 1);
export const nextUtcMonth = () => nextUtc(1, 0);

export type CapBlock = { status: 429 | 503; body: Record<string, unknown>; retryAfter?: number };

/** The first limit this call would break, or null. Counts the call against the minute window when it passes 1. */
export async function capBlock(
  userId: string, plan: PlanId, feature: CapFeature, log: FastifyBaseLogger
): Promise<CapBlock | null> {
  if (await aiPaused(plan !== 'free', log)) {
    return { status: 503, body: { error: 'AI features are paused for today. Please try again tomorrow.', code: 'ai_paused' } };
  }
  const limits = limitsFor(plan);
  const limit = (scope: 'minute' | 'day' | 'month', resets_at: string, error: string): CapBlock => ({
    status: 429,
    body: { error, code: 'ai_limit', scope, resets_at },
    retryAfter: Math.max(1, Math.ceil((Date.parse(resets_at) - Date.now()) / 1000)),
  });

  const minuteKey = `ratelimit:ai-rpm:${userId}`;
  const inMinute = await incrementCounter(userId, 60, 'ai-rpm').catch(() => 0);
  if (inMinute > limits.rpm) {
    const ttl = await redis.pttl(minuteKey).catch(() => 60_000);
    return limit('minute', new Date(Date.now() + (ttl > 0 ? ttl : 60_000)).toISOString(), 'Too many AI requests. Wait a minute and try again.');
  }
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM ai_requests WHERE user_id = $1 AND status = 'ok' AND feature = ANY($2) AND created_at >= ${DAY_START}`,
    [userId, loggedAs(feature)]
  );
  if (rows[0].n >= limits.daily[feature]) {
    return limit('day', nextUtcDay(), "You have reached today's limit for this AI feature. It resets at midnight UTC.");
  }
  if ((await monthTokens(userId)) >= limits.month_tokens) {
    return limit('month', nextUtcMonth(), 'You have used this month\'s AI allowance. It resets on the 1st (UTC).');
  }
  return null;
}

/** capBlock() for a route: replies and returns true when blocked. */
export async function blockedByCaps(
  reply: FastifyReply, userId: string, plan: PlanId, feature: CapFeature
): Promise<boolean> {
  const block = await capBlock(userId, plan, feature, reply.log);
  if (!block) return false;
  if (block.retryAfter) reply.header('Retry-After', String(block.retryAfter));
  reply.code(block.status).send(block.body);
  return true;
}
