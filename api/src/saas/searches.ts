import type { FastifyInstance } from 'fastify';
import { isValidUuid } from '../app';
import { pool } from '../db';
import { requireUser, SaasError } from './session';

/**
 * Saved searches: POST /v1/searches {name?, params}, GET /v1/searches, DELETE /v1/searches/:id. `params` is the query
 * of GET /v1/jobs plus the web's structured filters (only the keys below), stored as given for alerts to run later.
 * Values are scalars; cities and skills may also be lists of strings. At most MAX_SAVED per user (409
 * `limit_reached`). Signed in only.
 */
export const MAX_SAVED = 20;
const TEXT_KEYS = ['q', 'nl', 'company', 'country', 'location', 'workplace_type', 'posted_within_days', 'exclude', 'match', 'ats_provider', 'sort'];
/** Filter values: a word or two, lower case (job_category "data_science", seniority "senior", company_type "gcc"). */
const WORD_KEYS = ['job_category', 'company_type', 'seniority', 'employment_type'];
/** Numeric filters and their ranges. */
const NUM_KEYS: Record<string, [number, number]> = {
  yoe_min: [0, 50], yoe_max: [0, 50], salary_lpa_min: [0, 1000], salary_lpa_max: [0, 1000], notice_max_days: [0, 365],
};
const FLAG_KEYS = ['include_hidden', 'anywhere'];
const LIST_KEYS = ['cities', 'skills'];
const KEYS = [...TEXT_KEYS, ...WORD_KEYS, ...Object.keys(NUM_KEYS), ...FLAG_KEYS, ...LIST_KEYS];
const MAX_LIST = 20;

/** Why `params[key]` is not acceptable, or null. */
export function paramProblem(key: string, v: unknown): string | null {
  if (!KEYS.includes(key)) return 'is not a search parameter';
  if (LIST_KEYS.includes(key)) {
    const ok = typeof v === 'string' ? v.trim().length > 0 && v.length <= 300
      : Array.isArray(v) && v.length > 0 && v.length <= MAX_LIST && v.every((x) => typeof x === 'string' && x.trim().length > 0 && x.length <= 100);
    return ok ? null : `must be a non-empty string or a list of at most ${MAX_LIST} strings`;
  }
  if (Array.isArray(v)) return 'must be a single value';
  if (key in NUM_KEYS) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
    const [lo, hi] = NUM_KEYS[key];
    return Number.isFinite(n) && n >= lo && n <= hi ? null : `must be a number from ${lo} to ${hi}`;
  }
  if (FLAG_KEYS.includes(key)) return v === true || v === false || ['1', '0', 'true', 'false'].includes(String(v)) ? null : 'must be 1 or 0';
  if (WORD_KEYS.includes(key)) return typeof v === 'string' && /^[a-z][a-z0-9_ -]{0,39}$/i.test(v.trim()) ? null : 'must be a short word';
  return ['string', 'number', 'boolean'].includes(typeof v) && String(v).length <= 300 ? null : 'must be text of at most 300 characters';
}

export async function searchRoutes(app: FastifyInstance) {
  app.post('/v1/searches', {
    schema: {
      body: {
        type: 'object', required: ['params'], additionalProperties: false,
        properties: {
          name: { type: 'string', maxLength: 80 },
          params: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'array'] }, maxProperties: KEYS.length },
        },
      },
    },
  }, async (request, reply) => {
    const user = await requireUser(request);
    const b = request.body as { name?: string; params: Record<string, unknown> };
    for (const [k, v] of Object.entries(b.params)) {
      const problem = paramProblem(k, v);
      if (problem) throw new SaasError(400, 'invalid_input', `\`params.${k}\` ${problem}.`);
    }
    if (!Object.keys(b.params).length) throw new SaasError(400, 'invalid_input', 'Nothing to save: `params` is empty.');
    // One statement, so two parallel saves cannot both pass the cap.
    const { rows } = await pool.query(
      `INSERT INTO saved_searches (user_id, name, params)
       SELECT $1, $2, $3::jsonb WHERE (SELECT count(*) FROM saved_searches WHERE user_id = $1) < ${MAX_SAVED}
       RETURNING id, name, params, created_at`,
      [user.id, b.name?.trim() || null, JSON.stringify(b.params)]
    );
    if (!rows[0]) throw new SaasError(409, 'limit_reached', `You can save up to ${MAX_SAVED} searches. Delete one to save another.`);
    return reply.code(201).send(rows[0]);
  });

  app.get('/v1/searches', async (request, reply) => {
    const user = await requireUser(request);
    const { rows } = await pool.query(
      'SELECT id, name, params, created_at FROM saved_searches WHERE user_id = $1 ORDER BY created_at DESC, id', [user.id]
    );
    reply.header('Cache-Control', 'no-store');
    return { searches: rows, max: MAX_SAVED };
  });

  app.delete('/v1/searches/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'Saved search not found.');
    const { rowCount } = await pool.query('DELETE FROM saved_searches WHERE id = $1 AND user_id = $2', [id, user.id]);
    if (!rowCount) throw new SaasError(404, 'not_found', 'Saved search not found.');
    return reply.code(204).send();
  });
}
