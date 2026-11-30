import { cleanRoute, cleanVisitorId } from '../events';

/**
 * First-touch attribution a new account is created with: where the visitor's first visit came from. The web sends it
 * (POST /v1/auth/email/verify body `attribution`; the OAuth start URL's `attr` param, kept in the Redis state) in the same
 * short, scrubbed form the visit event uses. Everything is re-cleaned here; nothing else about the visit is kept.
 */
export interface Attribution {
  visitorId: string | null;
  source: string | null;
  medium: string | null;
  campaign: string | null;
  landing: string | null;
}

const tag = (v: unknown) => (typeof v === 'string' && v ? v.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || null : null);

export function cleanAttribution(raw: unknown): Attribution | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const landing = typeof r.landing === 'string' && r.landing.startsWith('/') ? cleanRoute(r.landing) : null;
  return { visitorId: cleanVisitorId(r.visitor_id), source: tag(r.source), medium: tag(r.medium), campaign: tag(r.campaign), landing };
}

/** The OAuth start URL's `attr` query param: JSON, 600 characters at most. */
export function parseAttrParam(v: unknown): Attribution | undefined {
  if (typeof v !== 'string' || v.length > 600) return undefined;
  try { return cleanAttribution(JSON.parse(v)); } catch { return undefined; }
}
