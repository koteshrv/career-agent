/**
 * Friendly text for the API's limit and pause answers: 409 resume_limit, 429 ai_limit, 503 ai_paused.
 * No imports, so scripts/limits.test.ts runs it straight in node.
 */
export interface LimitBody { code?: unknown; limit?: unknown; scope?: unknown; resets_at?: unknown }
export interface LimitInfo { kind: 'resume_limit' | 'ai_limit' | 'ai_paused'; message: string; upgrade: boolean }

/** Resumes an account keeps, by plan. The server enforces it; this is for copy only. */
export const RESUME_LIMITS = { free: 1, pro: 4 } as const;
/** Generated documents kept, by plan, each for DOCUMENT_DAYS. */
export const DOCUMENT_LIMITS = { free: 5, pro: 30 } as const;
export const DOCUMENT_DAYS = 90;
/** Postings a day from the job index, by who is asking (career-agent-api src/quota.ts). The server enforces it; this is for copy only. */
export const FEED_LIMITS = { anon: 1_500, free: 5_000, pro: 20_000 } as const;

/** "at 5:30 AM" today, "on 19 Oct at 5:30 AM" otherwise; '' when the server sent no usable time. */
export function resetPhrase(iso: unknown, now = new Date()): string {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? `at ${time}` : `on ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} at ${time}`;
}

export function limitInfo(status: number, body: LimitBody, plan: 'free' | 'pro' = 'free', now = new Date()): LimitInfo | null {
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
