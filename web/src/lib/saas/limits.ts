/**
 * Friendly text for the API's limit and pause answers: 402 allowance_exhausted, 409 resume_limit, 429 ai_limit,
 * 503 ai_paused. No imports, so scripts/limits.test.ts runs it straight in node.
 */
export interface LimitBody { code?: unknown; limit?: unknown; scope?: unknown; resets_at?: unknown; feature?: unknown; resetsAt?: unknown }
export interface LimitInfo { kind: 'resume_limit' | 'ai_limit' | 'ai_paused' | 'allowance'; message: string; upgrade: boolean }

/** The monthly AI allowances (career-agent-api src/saas/credits.ts). */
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

interface UsageLike { creditsIncluded: number; creditsUsed: number; features?: Partial<Record<Allowance, { used: number; limit: number }>> }
/** What is left for a feature: its own allowance on an API that sends them, else the older API's shared credits. */
export function allowanceLeft(usage: UsageLike, feature: string): number {
  const f = usage.features?.[ALLOWANCE_OF[feature] ?? (feature as Allowance)];
  if (usage.features) return f ? Math.max(0, f.limit - f.used) : 0;
  return Math.max(0, usage.creditsIncluded - usage.creditsUsed);
}

/** "1 November"; '' when the server sent no usable time. */
export function resetDay(iso: unknown): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '';
}

/** Resumes an account keeps, by plan. The server enforces it; this is for copy only. */
export const RESUME_LIMITS = { free: 1, pro: 4 } as const;
/** Generated documents kept, by plan, each for DOCUMENT_DAYS. */
export const DOCUMENT_LIMITS = { free: 5, pro: 30 } as const;
export const DOCUMENT_DAYS = 90;
/**
 * Results one search can show, by who is asking (career-agent-api src/quota.ts resultCaps). The server enforces it
 * and sends the caller's own `cap`; this is for copy only, such as the next plan's number.
 */
export const RESULT_LIMITS = { anon: 20, free: 200, pro: 400 } as const;
/** Daily safety nets (src/quota.ts): searches a day without an account, postings a day signed in. Copy only. */
export const DAILY_LIMITS = { anonSearches: 15, free: 3_000, pro: 6_000 } as const;

export interface CapNotice { title: string; body: string; action: 'sign_in' | 'upgrade' | null }
const count = (v: number) => v.toLocaleString('en-US');

/** What to say at the end of a search the API capped (`capped: true, cap, reason`). */
export function capNotice(reason: unknown, cap: unknown): CapNotice {
  const n = typeof cap === 'number' && cap > 0 ? cap : null;
  if (reason === 'sign_in') {
    return {
      title: 'Sign in to see all results',
      body: `Without an account, a search shows its first ${count(n ?? RESULT_LIMITS.anon)} results. A free account shows up to ${count(RESULT_LIMITS.free)}.`,
      action: 'sign_in',
    };
  }
  if (reason === 'upgrade') {
    return {
      title: `Upgrade to Pro to see up to ${count(RESULT_LIMITS.pro)} results per search, or narrow your search`,
      body: `Free shows the first ${count(n ?? RESULT_LIMITS.free)} results of a search. A keyword, a city or a date filter brings the rest into view.`,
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

export function limitInfo(status: number, body: LimitBody, plan: 'free' | 'pro' = 'free', now = new Date()): LimitInfo | null {
  if (status === 402 && body.code === 'allowance_exhausted') {
    const names = ALLOWANCE_NAMES[body.feature as Allowance] ?? { one: 'AI action', many: 'AI actions' };
    const n = typeof body.limit === 'number' ? body.limit : null;
    const day = resetDay(body.resetsAt);
    const used = `You have used ${plan === 'pro' ? 'this billing month’s' : 'this month’s'} ${n === null ? '' : `${n} `}${n === 1 ? names.one : names.many}.`;
    const resets = day ? ` ${n === 1 ? 'It resets' : 'They reset'} on ${day}.` : '';
    return plan === 'pro'
      ? { kind: 'allowance', upgrade: false, message: `${used}${resets}` }
      : { kind: 'allowance', upgrade: true, message: `${used}${resets} Upgrade to Pro for more.` };
  }
  if (status === 409 && body.code === 'resume_limit') {
    const n = typeof body.limit === 'number' ? body.limit : RESUME_LIMITS[plan];
    return plan === 'pro'
      ? { kind: 'resume_limit', upgrade: false, message: `Your account keeps up to ${n} resumes. Delete one to add another.` }
      : { kind: 'resume_limit', upgrade: true, message: `The free plan keeps ${n} resume${n === 1 ? '' : 's'}. Delete it to add another, or upgrade to Pro to keep up to ${RESUME_LIMITS.pro}.` };
  }
  if (status === 429 && body.code === 'ai_limit') {
    const resets = resetPhrase(body.resets_at, now);
    const what = /month/i.test(String(body.scope ?? '')) ? 'this month’s AI budget' : 'today’s AI limit for this feature';
    return { kind: 'ai_limit', upgrade: false, message: `You have used ${what}. It resets ${resets || 'soon'}.` };
  }
  if (status === 503 && body.code === 'ai_paused') {
    return { kind: 'ai_paused', upgrade: false, message: 'AI features are paused for a few minutes while we catch up. Everything else works; try again shortly.' };
  }
  return null;
}

/** A failed AI call as one line: the server's own message, and when the allowance resets if it said. */
export function aiFailureText(status: number, body: LimitBody & { resetsAt?: unknown }, message: string, now = new Date()): string {
  if (status === 401) return 'Sign in to use AI.';
  const resets = resetPhrase(body.resetsAt ?? body.resets_at, now);
  return `${message || 'The AI could not answer just now. Try again.'}${resets ? ` It resets ${resets}.` : ''}`;
}
