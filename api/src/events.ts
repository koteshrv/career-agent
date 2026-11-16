import { pool } from './db';

/**
 * First-party product analytics: a small allowlist of event names, batched into product_events (migration 0084).
 * No IP, email or free text is ever stored. emit() is synchronous, never throws and never blocks a request; a failed
 * insert drops that batch (analytics must not break anything).
 */
export const EVENT_NAMES = new Set([
  'signup', 'login', 'search', 'job_view', 'apply_click', 'job_save', 'resume_build', 'ai_call', 'ai_fail',
  'out_of_credits', 'upgrade_view', 'payment_start', 'payment_ok', 'client_error', 'api_error',
  'extension_seen', 'extension_apply', 'extension_autofill',
]);
const MAX_QUEUE = 2000, FLUSH_AT = 50, FLUSH_MS = 2000, MAX_PROPS_BYTES = 1024;

export interface ProductEvent { name: string; userId?: string | null; props?: unknown; maxBytes?: number; maxStr?: number; route?: unknown; status?: number | null }
type Row = { u: string | null; n: string; p: string; r: string | null; s: number | null };

/** Drops what must never be stored: query strings/fragments on paths, emails, long token-like runs. */
export function scrub(s: string, max: number): string {
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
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
    queue.push({
      u: uid, n: e.name, p: JSON.stringify(cleanProps(e.props, e.maxBytes, e.maxStr)), r: cleanRoute(e.route),
      s: Number.isInteger(e.status) ? (e.status as number) : null,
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
    `INSERT INTO product_events (user_id, name, props, route, status)
     SELECT (SELECT id FROM users WHERE id = t.u), t.n, t.p::jsonb, t.r, t.s
     FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::int[]) AS t(u, n, p, r, s)`,
    [rows.map((r) => r.u), rows.map((r) => r.n), rows.map((r) => r.p), rows.map((r) => r.r), rows.map((r) => r.s)]
  ).catch(() => {}); // ponytail: a failed batch is dropped, not retried
}
