import type { FastifyInstance } from 'fastify';
import { isValidUuid } from '../app';
import { pool } from '../db';
import { requireUser, SaasError } from './session';

/**
 * Saved searches: POST /v1/searches {name?, params}, GET /v1/searches, DELETE /v1/searches/:id. `params` is the query
 * of GET /v1/jobs (only the keys below, scalar values), stored as given for alerts to run later. At most MAX_SAVED per
 * user (409 `limit_reached`). Signed in only.
 */
export const MAX_SAVED = 20;
const KEYS = ['q', 'nl', 'company', 'country', 'location', 'workplace_type', 'posted_within_days', 'exclude', 'match', 'ats_provider', 'sort'];

export async function searchRoutes(app: FastifyInstance) {
  app.post('/v1/searches', {
    schema: {
      body: {
        type: 'object', required: ['params'], additionalProperties: false,
        properties: {
          name: { type: 'string', maxLength: 80 },
          params: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'], maxLength: 300 }, maxProperties: KEYS.length },
        },
      },
    },
  }, async (request, reply) => {
    const user = await requireUser(request);
    const b = request.body as { name?: string; params: Record<string, string | number | boolean> };
    const bad = Object.keys(b.params).find((k) => !KEYS.includes(k));
    if (bad) throw new SaasError(400, 'invalid_input', `\`params.${bad}\` is not a search parameter.`);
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
