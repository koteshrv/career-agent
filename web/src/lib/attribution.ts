/**
 * Where a visit came from, for the owner's Sources table: ?utm_source / utm_medium / utm_campaign (a link the owner tagged),
 * else the referring site's hostname. Short scalar strings only: no full URL, path or query is ever sent (the API scrubs them too).
 */
import { getVisitorId, isDoNotTrack } from './visitor.ts';

const clean = (v: string | null) => (v ? v.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) : undefined);

export function visitSource(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const u = new URL(window.location.href);
    const q = u.searchParams;
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign']) {
      const v = clean(q.get(k));
      if (v) out[k] = v;
    }
    if (document.referrer) {
      const host = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (host && host !== window.location.hostname) out.ref_host = clean(host)!;
    }
    if (!out.utm_source && !out.ref_host) {
      const m = u.pathname.match(/^\/(?:r|invite)\/([a-z0-9_-]{4,40})/i);
      const refCode = m?.[1] ?? q.get('ref');
      const code = refCode ? clean(refCode) : undefined;
      if (code) {
        out.invite_code = code;
      }
    }
  } catch { /* bad URL or referrer */ }
  return out;
}

/**
 * First touch: the first visit's source, kept in this browser (`ca_first`) next to the anonymous visitor id, and sent once, when
 * an account is created, so the owner can see where sign-ups come from. Same scrubbed form as visitSource() plus the landing
 * path (no query, no host). Nothing is kept when Do Not Track is on. A browser that already had a visitor id before this
 * shipped with no UTM/referrer/invite stays unknown rather than being called direct.
 */
const FIRST_KEY = 'ca_first';
export interface SignupAttribution { visitor_id?: string; source?: string; medium?: string; campaign?: string; landing?: string }

export function recordFirstTouch(): void {
  try {
    if (isDoNotTrack()) return;
    const rawExisting = localStorage.getItem(FIRST_KEY);
    if (rawExisting) {
      try {
        const parsed = JSON.parse(rawExisting) as { source?: string };
        if (parsed && parsed.source) return;
      } catch {
        return;
      }
    }
    const known = !!localStorage.getItem('ca_vid');
    const v = visitSource();
    const hasExplicitOrigin = Boolean(v.utm_source || v.ref_host || v.invite_code);
    if (known && !hasExplicitOrigin) {
      if (!rawExisting) localStorage.setItem(FIRST_KEY, JSON.stringify({}));
      return;
    }
    const first = v.invite_code && !v.utm_source && !v.ref_host
      ? {
          source: 'invite',
          medium: 'link',
          campaign: v.invite_code,
          landing: window.location.pathname.slice(0, 80),
        }
      : {
          source: v.utm_source || v.ref_host || 'direct',
          medium: v.utm_medium,
          campaign: v.utm_campaign,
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
