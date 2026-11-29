import type { FastifyRequest } from 'fastify';
import { pool } from './db';

/**
 * error_log (migration 0085): every 5xx / unhandled error (error handlers in app.ts and saas/index.ts, plus the onResponse
 * fallback for a 5xx sent without throwing), failed cron runs (cronRuns.ts) and POST /v1/client-errors. Read by
 * GET /v1/admin/errors. Never throws, never blocks the request; a failed insert is dropped.
 * Secrets are redacted before anything is stored (redactBody / scrubSecrets); routes that carry resumes, profiles,
 * prompts, credentials or payments never store a body at all (NO_BODY_PREFIXES).
 */
export const MAX_BODY = 2048, MAX_STACK = 4096, MAX_MSG = 500;

const SECRET_KEY = /authori[sz]ation|cookie|token|password|passwd|secret|api[-_ ]?key|credential|signature|otp|bearer/i;
// Free-text prefixes: AGENTS.md forbids logging prompts, profiles, resumes or model output.
const NO_BODY_PREFIXES = ['/v1/ai/', '/v1/resume', '/v1/documents', '/v1/profile', '/v1/billing', '/v1/auth', '/v1/telegram', '/v1/push', '/v1/feed/sync', '/v1/sync'];

/** Redacts secrets in free text: bearer tokens, `key=value` / `"key":"value"` pairs for secret-like keys, URL credentials, emails. */
export function scrubSecrets(s: string): string {
  return s
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [redacted]')
    .replace(/(\b[\w-]*(?:authori[sz]ation|cookie|token|password|passwd|secret|api[-_]?key|apikey|signature)[\w-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"'}\]]+)/gi, (_m, key: string, v: string) => `${key}${v[0] === '"' || v[0] === "'" ? `${v[0]}[redacted]${v[0]}` : '[redacted]'}`)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
}

function redactValue(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return v.length > 200 ? `${v.slice(0, 200)}...` : v;
  if (v === null || typeof v !== 'object') return v;
  if (depth >= 4) return '[nested]';
  if (Array.isArray(v)) return v.slice(0, 10).map((x) => redactValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 30)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : redactValue(x, depth + 1);
  return out;
}

const clip = (s: string, bytes: number) => (Buffer.byteLength(s) <= bytes ? s : Buffer.from(s).subarray(0, bytes).toString().replace(/�$/, ''));

/** The request body as <= 2 KB of redacted text (JSON objects have secret-keyed fields blanked and long strings cut), or null. */
export function redactBody(body: unknown): string | null {
  if (body === undefined || body === null) return null;
  let v: unknown = body;
  if (Buffer.isBuffer(v)) v = v.toString('utf8');
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { /* plain text */ } }
  let text: string;
  try { text = typeof v === 'string' ? (v.length > 200 ? `${v.slice(0, 200)}...` : v) : JSON.stringify(redactValue(v, 0)); } catch { return null; }
  if (!text || text === '{}') return null;
  return clip(scrubSecrets(text), MAX_BODY);
}

export const keepsBody = (url: string) => !NO_BODY_PREFIXES.some((p) => url.split('?')[0].startsWith(p));

export function redactText(s: unknown, max: number): string | null {
  return typeof s === 'string' && s ? clip(scrubSecrets(s), max) : null;
}

export interface ErrorRow {
  req_id?: string | null; method?: string | null; route?: string | null; status?: number | null; user_id?: string | null;
  source: 'api' | 'cron' | 'client'; message?: string | null; body?: unknown; stack?: string | null; ua?: string | null;
}

const lastAt = new Map<string, number>();
const THROTTLE_MS = 1000;

/** Fire-and-forget. The same route + status + message is written at most once a second, so a failing dependency cannot flood the table. */
export function logError(e: ErrorRow): void {
  try {
    const now = Date.now(), key = `${e.source}|${e.route}|${e.status}|${(e.message ?? '').slice(0, 80)}`;
    if (now - (lastAt.get(key) ?? 0) < THROTTLE_MS) return;
    if (lastAt.size > 500) lastAt.clear();
    lastAt.set(key, now);
    const uid = typeof e.user_id === 'string' && /^[0-9a-f-]{36}$/i.test(e.user_id) ? e.user_id : null;
    void pool.query(
      `INSERT INTO error_log (req_id, method, route, status, user_id, source, message, body_excerpt, stack, ua)
       VALUES ($1, $2, $3, $4, (SELECT id FROM users WHERE id = $5), $6, $7, $8, $9, $10)`,
      [e.req_id ?? null, e.method ?? null, e.route ?? null, Number.isInteger(e.status) ? e.status : null, uid, e.source,
        redactText(e.message, MAX_MSG), redactBody(e.body), redactText(e.stack, MAX_STACK), typeof e.ua === 'string' ? e.ua.slice(0, 200) : null]
    ).catch(() => {});
  } catch { /* never break the caller */ }
}

/** Marks requests whose error handler already wrote a row, so the onResponse fallback does not write a second one. */
const logged = new WeakSet<object>();

/** Logs a 5xx for a request (error handler or onResponse fallback). `peek` gives the signed-in user id when already resolved. */
export function logRequestError(request: FastifyRequest, status: number, error: Error | null, peek: (r: FastifyRequest) => string | null): void {
  if (logged.has(request)) return;
  logged.add(request);
  const url = request.url ?? '';
  logError({
    req_id: request.id, method: request.method, route: request.routeOptions?.url ?? url.split('?')[0].slice(0, 120), status, source: 'api',
    user_id: peek(request), message: error?.message ?? `HTTP ${status}`, stack: error?.stack,
    body: keepsBody(url) ? request.body : undefined, ua: request.headers['user-agent'],
  });
}
