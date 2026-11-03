/**
 * The owner's pass links (/r/<code>, career-agent-api src/saas/referralLinks.ts). Not the friend invite in referral.ts
 * (that one owns the `ca_ref` key), so this keeps its own. The landing page stores the code; whichever of the page or
 * AuthProvider sees a session first redeems it once and drops the key, whatever the answer.
 */
const KEY = 'ca_ref_link';

export const storeRefLink = (code: string) => { try { localStorage.setItem(KEY, JSON.stringify({ code })); } catch { /* storage blocked */ } };
export const clearRefLink = () => { try { localStorage.removeItem(KEY); } catch { /* storage blocked */ } };
export function pendingRefLink(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { code?: unknown } | null;
    return v && typeof v.code === 'string' && /^[\w-]{6,32}$/.test(v.code) ? v.code : null;
  } catch {
    return null;
  }
}
