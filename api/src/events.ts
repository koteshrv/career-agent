import type { FastifyRequest } from 'fastify';
import { pool } from './db';

/**
 * First-party product analytics: a small allowlist of event names, batched into product_events (migration 0084).
 * No IP is stored; only a random visitor id and coarse location (country/region/city) taken from Cloudflare headers.
 * No email or free text is ever stored. emit() is synchronous, never throws and never blocks a request; a failed
 * insert drops that batch (analytics must not break anything).
 */
export const EVENT_NAMES = new Set([
  'signup', 'login', 'search', 'job_view', 'apply_click', 'job_save', 'resume_build', 'ai_call', 'ai_fail',
  'out_of_credits', 'upgrade_view', 'payment_start', 'payment_ok', 'client_error', 'api_error',
  'extension_seen', 'extension_apply', 'extension_autofill', 'visit',
  'selfhost_heartbeat', // hosted receiver of self-host installs' weekly heartbeat (src/selfhost/telemetry.ts)
]);
const MAX_QUEUE = 2000, FLUSH_AT = 50, FLUSH_MS = 2000, MAX_PROPS_BYTES = 1024;

export interface ProductEvent {
  name: string;
  userId?: string | null;
  props?: unknown;
  maxBytes?: number;
  maxStr?: number;
  route?: unknown;
  status?: number | null;
  req?: FastifyRequest | { headers?: Record<string, unknown> } | null;
  /** The visitor id when the request cannot carry the header (an OAuth callback is a browser redirect). Wins over the header. */
  visitorId?: unknown;
}
type Row = {
  u: string | null;
  n: string;
  p: string;
  r: string | null;
  s: number | null;
  v: string | null;
  c: string | null;
  rg: string | null;
  ct: string | null;
};

export interface VisitorInfo {
  visitorId: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
}

export function cleanVisitorId(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) ? s.toLowerCase() : null;
}

/** Obvious automation: no User-Agent, or a crawler, headless browser or HTTP library. Their page loads are not visits. */
const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|meta-externalagent|embedly|preview|lighthouse|pagespeed|ptst|headless|phantom|puppeteer|playwright|selenium|curl|wget|python|httpx|node-fetch|undici|axios|go-http|java\/|okhttp|scrapy|libwww|dataprovider|censys|zgrab|perplexity|anthropic/i;
export const isBotUserAgent = (ua: unknown): boolean => typeof ua !== 'string' || ua.length < 10 || BOT_UA.test(ua);

export function visitorFromHeaders(headers?: Record<string, unknown> | null): VisitorInfo {
  if (!headers || typeof headers !== 'object') {
    return { visitorId: null, country: null, region: null, city: null };
  }
  const lower: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(headers)) {
    lower[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }

  const visitorId = cleanVisitorId(lower['x-visitor-id']);

  const rawCountry = lower['cf-ipcountry'];
  const cStr = typeof rawCountry === 'string' ? rawCountry.trim().toUpperCase() : '';
  const country = /^[A-Z]{2}$/.test(cStr) && cStr !== 'XX' && cStr !== 'T1' ? cStr : null;

  const clean = (val: unknown): string | null => {
    if (typeof val !== 'string') return null;
    const s = val.replace(/[\x00-\x1f\x7f]/g, '').toWellFormed().trim().slice(0, 64);
    return s.length > 0 ? s : null;
  };

  const region = clean(lower['cf-region']);
  const city = clean(lower['cf-ipcity']);

  return { visitorId, country, region, city };
}

export function visitorFromRequest(
  reqOrHeaders?: { headers?: Record<string, unknown> } | Record<string, unknown> | null
): VisitorInfo {
  if (!reqOrHeaders) return { visitorId: null, country: null, region: null, city: null };
  const headers =
    'headers' in reqOrHeaders && reqOrHeaders.headers && typeof reqOrHeaders.headers === 'object'
      ? reqOrHeaders.headers
      : reqOrHeaders;
  return visitorFromHeaders(headers as Record<string, unknown>);
}

/** Drops what must never be stored: query strings/fragments on paths, emails, long token-like runs. */
export function scrub(s: string, max: number): string {
  return s
    .replace(/[\w.+-]{1,254}@[\w-]{1,255}\.[\w.-]{1,255}/g, '[email]')
    .replace(/([\/\w.=-])[?#][^\s)'"]*/g, '$1')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[token]')
    .slice(0, max);
}

/** At most 10 short scalar props; anything else is dropped. Over 1 KB serialised: no props at all. */
export function cleanProps(raw: unknown, maxBytes = MAX_PROPS_BYTES, maxStr = 100): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= 10) break;
    if (k.length > 40) continue;
    if (typeof v === 'string') out[k] = k === 'job_id' && /^[0-9a-f-]{36}$/i.test(v) ? v : scrub(v, maxStr); // job ids are public UUIDs; the token scrub would erase them
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else continue;
    n++;
  }
  return Buffer.byteLength(JSON.stringify(out)) > maxBytes ? {} : out;
}

export function cleanRoute(raw: unknown): string | null {
  return typeof raw === 'string' && raw ? scrub(raw, 120) : null;
}

let queue: Row[] = [];
let timer: NodeJS.Timeout | null = null;

export function emit(e: ProductEvent): void {
  try {
    if (!EVENT_NAMES.has(e.name) || queue.length >= MAX_QUEUE) return;
    const uid = typeof e.userId === 'string' && /^[0-9a-f-]{36}$/i.test(e.userId) ? e.userId : null;
    const info = visitorFromRequest(e.req);
    const { country, region, city } = info;
    const visitorId = cleanVisitorId(e.visitorId) ?? info.visitorId;
    queue.push({
      u: uid,
      n: e.name,
      p: JSON.stringify(cleanProps(e.props, e.maxBytes, e.maxStr)),
      r: cleanRoute(e.route),
      s: Number.isInteger(e.status) ? (e.status as number) : null,
      v: visitorId,
      c: country,
      rg: region,
      ct: city,
    });
    if (queue.length >= FLUSH_AT) void flushEvents();
    else if (!timer) { timer = setTimeout(() => void flushEvents(), FLUSH_MS); timer.unref(); }
  } catch { /* never break the caller */ }
}

export async function flushEvents(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  const rows = queue;
  if (!rows.length) return;
  queue = [];
  await pool.query(
    // The user lookup keeps a just-deleted account from failing the whole batch on the foreign key.
    `INSERT INTO product_events (user_id, name, props, route, status, visitor_id, country, region, city)
     SELECT (SELECT id FROM users WHERE id = t.u), t.n, t.p::jsonb, t.r, t.s, t.v, t.c, t.rg, t.ct
     FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::int[], $6::uuid[], $7::text[], $8::text[], $9::text[]) AS t(u, n, p, r, s, v, c, rg, ct)`,
    [
      rows.map((r) => r.u),
      rows.map((r) => r.n),
      rows.map((r) => r.p),
      rows.map((r) => r.r),
      rows.map((r) => r.s),
      rows.map((r) => r.v),
      rows.map((r) => r.c),
      rows.map((r) => r.rg),
      rows.map((r) => r.ct),
    ]
  ).catch(() => {}); // ponytail: a failed batch is dropped, not retried
}
