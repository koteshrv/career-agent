/**
 * Friendly text for the API's limit and pause answers: 402 out_of_credits (an older API: allowance_exhausted),
 * 409 resume_limit, 429 ai_limit, 503 ai_paused. No imports, so scripts/limits.test.ts runs it straight in node.
 */
export interface LimitBody {
  code?: unknown; limit?: unknown; scope?: unknown; resets_at?: unknown; feature?: unknown; resetsAt?: unknown; needed?: unknown; left?: unknown;
}
/** 'beta' is the free-for-everyone build (BETA_FREE): every limit reads as the plain daily message, with no numbers or upgrade. */
type Plan = 'free' | 'plus' | 'basic' | 'pro' | 'beta';
/** True for any paid pass. Basic and Plus are paid passes, so never compare a plan to 'pro' to gate a feature. */
export const isPaidPlan = (plan?: string | null) => Boolean(plan) && plan !== 'free';
export const DAILY_LIMIT_NOTICE = 'You\u2019ve reached today\u2019s limit for this. Try again tomorrow.';
export interface LimitInfo { kind: 'resume_limit' | 'ai_limit' | 'ai_paused' | 'allowance'; message: string; upgrade: boolean }

/** What one call of each kind spends (career-agent-api src/saas/credits.ts), when the API does not say. */
export const CREDIT_WEIGHTS = { evaluate: 0.5, evaluate_bulk: 2, draft: 0.5, tailor: 3, resume_import: 0.5, answer: 0.25 };
/** The credit weight an entitlement spends. */
export const KIND_OF: Record<string, keyof typeof CREDIT_WEIGHTS> = {
  ai_evaluate: 'evaluate', ai_drafts: 'draft', ai_tailor: 'tailor', ai_resume_import: 'resume_import',
};
/** Credits, to the quarter: 0.25, 2, 12.5. */
export const credits = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
/** "2 job evaluations · 2 drafts · 3 per tailored resume · 4 extension answers": what one credit buys. */
export function creditBuys(w: Partial<typeof CREDIT_WEIGHTS> = CREDIT_WEIGHTS): string {
  const x = { ...CREDIT_WEIGHTS, ...w };
  const per = (weight: number, one: string, many: string) =>
    weight >= 1 ? `${credits(weight)} per ${one}` : `${credits(1 / weight)} ${many}`;
  return [
    x.evaluate === 1 ? '1 job evaluation' : per(x.evaluate, 'job evaluation', 'job evaluations'),
    x.draft === 1 ? '1 draft' : per(x.draft, 'draft', 'drafts'),
    per(x.tailor, 'tailored resume', 'tailored resumes'),
    per(x.answer, 'extension answer', 'extension answers'),
  ].join(' · ');
}

/** An older API's monthly AI allowances. */
export type Allowance = 'evaluate' | 'draft' | 'answer' | 'resume_import';
export const ALLOWANCES: Allowance[] = ['evaluate', 'draft', 'answer', 'resume_import'];
export const ALLOWANCE_NAMES: Record<Allowance, { one: string; many: string }> = {
  evaluate: { one: 'job match evaluation', many: 'job match evaluations' },
  draft: { one: 'draft', many: 'drafts' },
  answer: { one: 'AI answer', many: 'AI answers' },
  resume_import: { one: 'resume import', many: 'resume imports' },
};
/** The allowance an entitlement spends. */
export const ALLOWANCE_OF: Record<string, Allowance> = {
  ai_evaluate: 'evaluate', ai_drafts: 'draft', ai_tailor: 'draft', ai_resume_import: 'resume_import',
};

interface UsageLike {
  creditsIncluded: number; creditsUsed: number; credits?: { used: number; limit: number; bonus?: number };
  weights?: Partial<typeof CREDIT_WEIGHTS>; features?: Partial<Record<Allowance, { used: number; limit: number }>>;
}
/** AI credits left: this month's pool plus any bonus credits, or on an API with per-feature allowances their sums. */
export const creditsLeft = (usage: UsageLike) =>
  usage.credits
    ? Math.max(0, usage.credits.limit - usage.credits.used) + (usage.credits.bonus ?? 0)
    : Math.max(0, usage.creditsIncluded - usage.creditsUsed);

/**
 * How many more calls of a feature fit: the credits left over its weight (a tailored resume needs 3); an older API's
 * own allowance for it, or its unweighted pool.
 */
export function allowanceLeft(usage: UsageLike, feature: string): number {
  if (usage.credits) {
    const w = { ...CREDIT_WEIGHTS, ...usage.weights }[KIND_OF[feature] ?? (feature as keyof typeof CREDIT_WEIGHTS)] ?? 1;
    return w > 0 ? Math.floor(creditsLeft(usage) / w + 1e-9) : Infinity;
  }
  const f = usage.features?.[ALLOWANCE_OF[feature] ?? (feature as Allowance)];
  if (usage.features) return f ? Math.max(0, f.limit - f.used) : 0;
  return creditsLeft(usage);
}

/** Razorpay's payment.failed for a card or UPI app that cannot hold a mandate ("This card is not eligible for recurring payments"). */
export const cannotRecur = (r: { error?: { description?: string; reason?: string } }) =>
  /recurring|auto.?renew|mandate|not eligible/i.test(`${r.error?.description ?? ''} ${r.error?.reason ?? ''}`);

/** "1 November"; '' when the server sent no usable time. */
export function resetDay(iso: unknown): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '';
}

/** Resumes an account keeps, by plan. The server enforces it; this is for copy only. */
export const RESUME_LIMITS = { free: 10, plus: 10, basic: 10, pro: 10 } as const;
/** Generated documents kept, by plan, each for DOCUMENT_DAYS. Plus and Pro (stored as 'basic') keep Free's. */
export const DOCUMENT_LIMITS = { free: 5, plus: 5, basic: 5, pro: 30 } as const;
/** AI credits a month, by plan, when the API does not say (GET /v1/billing/plans `credits`). */
export const PLAN_CREDITS = { free: 10, plus: 200, basic: 200, pro: 200 } as const; // plus/basic: passes bought earlier (the API sends their own pool)
export const DOCUMENT_DAYS = 90;
/**
 * Results one search can show, by who is asking (career-agent-api src/quota.ts resultCaps). The server enforces it
 * and sends the caller's own `cap`; this is for copy only, such as the next plan's number.
 */
export const RESULT_LIMITS = { anon: 100, free: 100, plus: 100, pro: 100 } as const;

export interface CapNotice { title: string; body: string; action: 'sign_in' | 'upgrade' | null }
const count = (v: number) => v.toLocaleString('en-US');

/** What to say at the end of a search the API capped (`capped: true, cap, reason`). */
export function capNotice(reason: unknown, cap: unknown): CapNotice {
  const n = typeof cap === 'number' && cap > 0 ? cap : null;
  if (reason === 'sign_in') {
    return {
      title: 'Narrow your search',
      body: `A search shows its first ${count(n ?? RESULT_LIMITS.anon)} results. A keyword, a city or a date filter brings the rest into view. We cap results to keep bots out. A free account gets more room.`,
      action: 'sign_in',
    };
  }
  if (reason === 'upgrade') {
    return {
      title: 'You have reached the end of your plan\u2019s results',
      body: `Your plan shows the first ${count(n ?? RESULT_LIMITS.free)} results of a search. Upgrade to see more, or add a keyword, a city or a date filter to bring the rest into view.`,
      action: 'upgrade',
    };
  }
  return {
    title: 'Narrow your search',
    body: `A search shows its first ${n ? count(n) : 'few hundred'} results. Add a keyword, a city or a date filter to see the rest.`,
    action: null,
  };
}

/** "at 5:30 AM" today, "on 19 Oct at 5:30 AM" otherwise; '' when the server sent no usable time. */
export function resetPhrase(iso: unknown, now = new Date()): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? `at ${time}` : `on ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} at ${time}`;
}

const upgradeHint = (_plan: Plan) => ` Get Pro for ${PLAN_CREDITS.pro} AI credits a month.`;

export function limitInfo(status: number, body: LimitBody, plan: Plan = 'free', now = new Date()): LimitInfo | null {
  if (plan === 'beta' && ((status === 402 && (body.code === 'out_of_credits' || body.code === 'allowance_exhausted')) || (status === 429 && body.code === 'ai_limit'))) {
    return { kind: status === 429 ? 'ai_limit' : 'allowance', upgrade: false, message: DAILY_LIMIT_NOTICE };
  }
  if (plan === 'beta' || plan === 'basic' || plan === 'plus') plan = 'pro'; // paid passes count as paid for AI features and have no limit upgrade path
  if (status === 402 && body.code === 'out_of_credits') {
    const day = resetDay(body.resetsAt);
    const resets = day ? ` Credits reset on ${day}.` : '';
    const n = typeof body.needed === 'number' ? body.needed : null;
    const left = typeof body.left === 'number' ? body.left : null;
    // An older API's 402 out_of_credits says neither.
    const what = n !== null && left !== null
      ? `This needs ${credits(n)} AI credit${n === 1 ? '' : 's'} and you have ${credits(left)} left.`
      : 'You have used this month’s AI credits.';
    return plan === 'pro'
      ? { kind: 'allowance', upgrade: false, message: `${what}${resets}` }
      : { kind: 'allowance', upgrade: true, message: `${what}${resets}${upgradeHint(plan)}` };
  }
  if (status === 402 && body.code === 'allowance_exhausted') {
    const names = ALLOWANCE_NAMES[body.feature as Allowance] ?? { one: 'AI action', many: 'AI actions' };
    const n = typeof body.limit === 'number' ? body.limit : null;
    const day = resetDay(body.resetsAt);
    const used = `You have used ${plan === 'pro' ? 'this billing month’s' : 'this month’s'} ${n === null ? '' : `${n} `}${n === 1 ? names.one : names.many}.`;
    const resets = day ? ` ${n === 1 ? 'It resets' : 'They reset'} on ${day}.` : '';
    return plan === 'pro'
      ? { kind: 'allowance', upgrade: false, message: `${used}${resets}` }
      : { kind: 'allowance', upgrade: true, message: `${used}${resets}${upgradeHint(plan)}` };
  }
  if (status === 409 && body.code === 'resume_limit') {
    const n = typeof body.limit === 'number' ? body.limit : RESUME_LIMITS[plan];
    return plan === 'pro'
      ? { kind: 'resume_limit', upgrade: false, message: `Your account keeps up to ${n} resumes. Delete one to add another.` }
      : { kind: 'resume_limit', upgrade: true, message: `The free plan keeps ${n} resume${n === 1 ? '' : 's'}. Delete ${n === 1 ? 'it' : 'one'} to add another.` };
  }
  if (status === 429 && body.code === 'ai_limit') {
    const resets = resetPhrase(body.resets_at, now);
    const what = /month/i.test(String(body.scope ?? '')) ? 'this month’s AI budget' : 'today’s AI limit for this feature';
    return { kind: 'ai_limit', upgrade: false, message: `You have used ${what}. It resets ${resets || 'soon'}.` };
  }
  if (status === 503 && body.code === 'ai_paused') {
    return { kind: 'ai_paused', upgrade: false, message: 'AI features are paused for a few minutes while we catch up. Everything else works; try again shortly.' };
  }
  // Self-hosted server with no AI provider set: not a limit, a setup step. Everything outside AI keeps working.
  if (status === 503 && body.code === 'ai_not_configured') {
    return { kind: 'ai_paused', upgrade: false, message: 'No AI provider is set. Add one in Settings → Self-host; tailoring, scoring and chat need it, everything else works.' };
  }
  return null;
}

/** A failed AI call as one line: the server's own message, and when the allowance resets if it said. */
export function aiFailureText(status: number, body: LimitBody & { resetsAt?: unknown }, message: string, now = new Date()): string {
  if (status === 401) return 'Sign in to use AI.';
  const resets = resetPhrase(body.resetsAt ?? body.resets_at, now);
  return `${message || 'The AI could not answer just now. Try again.'}${resets ? ` It resets ${resets}.` : ''}`;
}
