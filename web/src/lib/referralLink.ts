import { saas } from './saas/client';

/**
 * The owner's pass links (/r/<code>, career-agent-api src/saas/referralLinks.ts). Not the friend invite in referral.ts
 * (that one owns the `ca_ref` key), so this keeps its own. The landing page stores the code; whichever of the page or
 * AuthProvider sees a session first redeems it once and drops the key, whatever the answer.
 */
const KEY = 'ca_ref_link';

/** What the link offers, kept with the code so the sign-in page can show it without a second lookup (and a second counted click). */
export interface RefOffer { days: number; credits: number; friend: boolean }
export const storeRefLink = (code: string, offer?: RefOffer) => { try { localStorage.setItem(KEY, JSON.stringify({ code, offer })); } catch { /* storage blocked */ } };
export function pendingRefOffer(): RefOffer | null {
  try {
    const o = (JSON.parse(localStorage.getItem(KEY) ?? 'null') as { offer?: Partial<RefOffer> } | null)?.offer;
    return o && typeof o.days === 'number' && typeof o.credits === 'number' ? { days: o.days, credits: o.credits, friend: !!o.friend } : null;
  } catch {
    return null;
  }
}

/** One redeem per code per page load: sign-in can land on /signin, /auth/callback and /r/<code> in turn, and each wants the result. */
const inflight = new Map<string, ReturnType<ReturnType<typeof saas>['redeemRefLink']>>();
export function redeemOnce(code: string) {
  let p = inflight.get(code);
  if (!p) inflight.set(code, (p = saas().redeemRefLink(code)));
  return p;
}
export const clearRefLink = () => { try { localStorage.removeItem(KEY); } catch { /* storage blocked */ } };
export function pendingRefLink(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { code?: unknown } | null;
    return v && typeof v.code === 'string' && /^[\w-]{6,32}$/.test(v.code) ? v.code : null;
  } catch {
    return null;
  }
}
