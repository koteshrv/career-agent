import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { audit, requireAdmin } from './admin';
import { SaasError } from './session';

/**
 * Owner-editable feature switches (admin dashboard > Features), one JSON row in app_settings (key 'features', no new table):
 *   digest_enabled / digest_weekday / digest_max_items: the match digest (digest.ts). digest_weekday null = each user's own day;
 *     0-6 (0 = Sunday, UTC) sends every weekly digest on that day. digest_max_items = matches listed per email.
 *   nl_search_enabled: POST /v1/ai/parse-query (the search box's "Search as filters").
 *   similar_jobs_enabled: GET /v1/jobs/:id/similar.
 *   first_tailor_bonus_enabled / first_tailor_bonus_credits: a Free account's first successful tailor grants this many bonus credits once.
 * Nothing stored = DEFAULTS (everything on, bonus off). Every PUT is audited (`update_features`). Read through a 30 s in-process cache.
 */
export interface Features {
  digest_enabled: boolean; digest_weekday: number | null; digest_max_items: number;
  nl_search_enabled: boolean; similar_jobs_enabled: boolean;
  first_tailor_bonus_enabled: boolean; first_tailor_bonus_credits: number;
}
export const DEFAULT_FEATURES: Features = {
  digest_enabled: true, digest_weekday: null, digest_max_items: 15,
  nl_search_enabled: true, similar_jobs_enabled: true,
  first_tailor_bonus_enabled: false, first_tailor_bonus_credits: 3,
};
const BOOLS = ['digest_enabled', 'nl_search_enabled', 'similar_jobs_enabled', 'first_tailor_bonus_enabled'] as const;
const CACHE_MS = 30_000;

export class FeaturesError extends Error {}
const bad = (m: string): never => { throw new FeaturesError(m); };

/** Pure: a stored/PUT value over the defaults, every field checked. `partial` true (PUT) rejects unknown keys and bad values; false (read) falls back per field. */
export function validateFeatures(body: unknown, partial = true): Partial<Features> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return partial ? bad('body must be an object.') : {};
  const b = body as Record<string, unknown>;
  const out: Partial<Features> = {};
  const fail = (m: string) => { if (partial) bad(m); };
  for (const k of Object.keys(b)) if (!(k in DEFAULT_FEATURES)) fail(`Unknown key "${k}".`);
  for (const k of BOOLS) if (b[k] !== undefined) { if (typeof b[k] === 'boolean') out[k] = b[k] as boolean; else fail(`${k} must be true or false.`); }
  const w = b.digest_weekday;
  if (w !== undefined) { if (w === null || (Number.isInteger(w) && (w as number) >= 0 && (w as number) <= 6)) out.digest_weekday = w as number | null; else fail('digest_weekday must be 0-6 or null.'); }
  const m = b.digest_max_items;
  if (m !== undefined) { if (Number.isInteger(m) && (m as number) >= 1 && (m as number) <= 50) out.digest_max_items = m as number; else fail('digest_max_items must be a whole number from 1 to 50.'); }
  const c = b.first_tailor_bonus_credits;
  if (c !== undefined) { if (typeof c === 'number' && Number.isInteger(c * 4) && c >= 0.25 && c <= 20) out.first_tailor_bonus_credits = c; else fail('first_tailor_bonus_credits must be a multiple of 0.25 from 0.25 to 20.'); }
  return out;
}

let memo: { at: number; value: Features } | null = null;
export const forgetFeatures = () => { memo = null; };

/** The live switches. A read error keeps the last value (or the defaults): a settings hiccup must not switch features off. */
export async function loadFeatures(): Promise<Features> {
  if (memo && Date.now() - memo.at < CACHE_MS) return memo.value;
  try {
    const { rows } = await pool.query(`SELECT value FROM app_settings WHERE key = 'features'`);
    memo = { at: Date.now(), value: { ...DEFAULT_FEATURES, ...validateFeatures(rows[0]?.value, false) } };
  } catch {
    memo = { at: Date.now() - CACHE_MS + 5000, value: memo?.value ?? DEFAULT_FEATURES };
  }
  return memo.value;
}

const BONUS_REASON = 'first_tailor_bonus';
const BONUS_DAYS = 90;

/**
 * A Free account's first successful tailor: grant the configured bonus credits once (ai_bonus_credits, reason `first_tailor_bonus`;
 * the unique index of migration 0090 makes a second grant, even from a parallel tailor, a no-op). Never throws. True when granted.
 */
export async function grantFirstTailorBonus(userId: string, plan: string): Promise<boolean> {
  try {
    if (plan !== 'free') return false;
    const f = await loadFeatures();
    if (!f.first_tailor_bonus_enabled) return false;
    const { rowCount } = await pool.query(
      `INSERT INTO ai_bonus_credits (user_id, quarters, reason, expires_at) VALUES ($1, $2::int, $3, now() + make_interval(days => $4::int))
       ON CONFLICT (user_id) WHERE reason = '${BONUS_REASON}' DO NOTHING`,
      [userId, Math.round(f.first_tailor_bonus_credits * 4), BONUS_REASON, BONUS_DAYS]
    );
    return (rowCount ?? 0) > 0;
  } catch { return false; }
}

export async function featureRoutes(app: FastifyInstance) {
  // Public: which switches the web needs (hides "Search as filters" and "Similar jobs" when off). Nothing sensitive.
  app.get('/v1/features', async (_request, reply) => {
    const f = await loadFeatures();
    reply.header('Cache-Control', 'public, max-age=60');
    return { nl_search: f.nl_search_enabled, similar_jobs: f.similar_jobs_enabled };
  });

  app.get('/v1/admin/features', async (request, reply) => {
    await requireAdmin(request);
    reply.header('Cache-Control', 'no-store');
    forgetFeatures();
    return { ...(await loadFeatures()), defaults: DEFAULT_FEATURES };
  });

  app.put('/v1/admin/features', async (request, reply) => {
    const admin = await requireAdmin(request);
    let next: Partial<Features>;
    try { next = validateFeatures(request.body); } catch (err) {
      if (err instanceof FeaturesError) throw new SaasError(400, 'invalid_input', err.message);
      throw err;
    }
    const keys = Object.keys(next);
    if (!keys.length) throw new SaasError(400, 'invalid_input', 'Send at least one setting.');
    forgetFeatures();
    const before = await loadFeatures();
    const after = { ...before, ...next };
    await pool.query(
      `INSERT INTO app_settings (key, value, updated_by) VALUES ('features', $1::jsonb, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [JSON.stringify(after), admin.email]
    );
    await audit(admin, 'update_features', null, {
      keys, before: Object.fromEntries(keys.map((k) => [k, (before as unknown as Record<string, unknown>)[k]])), after: Object.fromEntries(keys.map((k) => [k, (after as unknown as Record<string, unknown>)[k]])),
    });
    forgetFeatures();
    reply.header('Cache-Control', 'no-store');
    return { ...(await loadFeatures()), defaults: DEFAULT_FEATURES };
  });
}
