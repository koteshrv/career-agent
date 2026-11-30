/**
 * Where a visit came from, for the owner's Sources table: ?utm_source / utm_medium / utm_campaign (a link the owner tagged),
 * else the referring site's hostname. Short scalar strings only: no full URL, path or query is ever sent (the API scrubs them too).
 */
import { getVisitorId, isDoNotTrack } from './visitor.ts';

const clean = (v: string | null) => (v ? v.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) : undefined);

export function visitSource(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const q = new URL(window.location.href).searchParams;
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign']) {
      const v = clean(q.get(k));
      if (v) out[k] = v;
    }
    if (document.referrer) {
      const host = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (host && host !== window.location.hostname) out.ref_host = clean(host)!;
    }
  } catch { /* bad URL or referrer */ }
  return out;
}

/**
 * First touch: the first visit's source, kept in this browser (`ca_first`) next to the anonymous visitor id, and sent once, when
 * an account is created, so the owner can see where sign-ups come from. Same scrubbed form as visitSource() plus the landing
 * path (no query, no host). Nothing is kept when Do Not Track is on. A browser that already had a visitor id before this
 * shipped has no real first touch left, so it stays unknown rather than being called direct.
 */
const FIRST_KEY = 'ca_first';
export interface SignupAttribution { visitor_id?: string; source?: string; medium?: string; campaign?: string; landing?: string }

export function recordFirstTouch(): void {
  try {
    if (isDoNotTrack() || localStorage.getItem(FIRST_KEY)) return;
    const known = !!localStorage.getItem('ca_vid');
    const v = visitSource();
    const first = known ? {} : {
      source: v.utm_source || v.ref_host || 'direct', medium: v.utm_medium, campaign: v.utm_campaign,
      landing: window.location.pathname.slice(0, 80),
    };
    localStorage.setItem(FIRST_KEY, JSON.stringify(first));
  } catch { /* storage blocked */ }
}

export function signupAttribution(): SignupAttribution | undefined {
  try {
    const vid = getVisitorId();
    if (!vid) return undefined;
    return { visitor_id: vid, ...JSON.parse(localStorage.getItem(FIRST_KEY) || '{}') };
  } catch { return undefined; }
}
