import type { FastifyInstance } from 'fastify';
import { isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { accountFor, entitlementsFor } from './credits';
import {
  companyKey, type FollowJob, MAX_FOLLOWS, MAX_SEARCH_ALERTS, NEW_COUNT_CAP, NEW_COUNT_DAYS, pushState, searchWhere,
} from './followAlerts';
import { paramProblem } from './searches';
import { requireUser, SaasError } from './session';

/**
 * Followed companies (GET/POST /v1/follows, DELETE /v1/follows/:id, POST /v1/follows/:id/seen) and saved-search alerts
 * (GET/POST /v1/search-alerts, PATCH/DELETE /v1/search-alerts/:id, POST /v1/search-alerts/:id/seen). Signed in only.
 * Both lists work on every plan with the same caps (MAX_FOLLOWS, MAX_SEARCH_ALERTS; 409 `limit_reached`); the `push`
 * flag is stored for everyone but only delivered for Pro with Telegram linked (alerts.ts runFollowAlerts), and every
 * row says so: `push_enabled` and `push_reason`. `new_count` is the number of jobs created since `last_seen_at`
 * (looked back at most NEW_COUNT_DAYS days, capped at NEW_COUNT_CAP with `new_count_capped`); POST .../seen resets it.
 */

const VISIBLE = `status = 'active' AND is_flagged = false AND hidden_reason IS NULL`;

export type Source = { kind: 'company'; key: string } | { kind: 'search'; params: Record<string, unknown> };

/** Jobs of a follow/search created after `since`, newest first. Company follows ride idx_jobs_active_company, searches the created_at index. */
export async function newJobsSince(src: Source, since: Date, limit: number): Promise<FollowJob[]> {
  const w = src.kind === 'company' ? { sql: 'company_key(company) = $1', args: [companyKey(src.key)] } : searchWhere(src.params);
  if (!w) return [];
  const { rows } = await pool.query<FollowJob>(
    `SELECT id::text AS job_id, title, company, location FROM jobs
     WHERE ${w.sql} AND ${VISIBLE} AND created_at > $${w.args.length + 1}
     ORDER BY created_at DESC LIMIT ${limit}`,
    [...w.args, since]
  );
  return rows;
}

async function newCount(src: Source, lastSeen: Date): Promise<{ new_count: number; new_count_capped: boolean }> {
  const since = new Date(Math.max(lastSeen.getTime(), Date.now() - NEW_COUNT_DAYS * 86400_000));
  const n = (await newJobsSince(src, since, NEW_COUNT_CAP + 1)).length;
  return { new_count: Math.min(n, NEW_COUNT_CAP), new_count_capped: n > NEW_COUNT_CAP };
}

async function pushContext(userId: string): Promise<{ entitled: boolean; linked: boolean }> {
  const [account, link] = await Promise.all([
    accountFor(userId),
    pool.query('SELECT 1 FROM telegram_links WHERE user_id = $1 AND blocked_at IS NULL', [userId]),
  ]);
  return { entitled: entitlementsFor(account.plan).includes('instant_alerts'), linked: link.rowCount === 1 };
}

const notFound = (what: string) => new SaasError(404, 'not_found', `${what} not found.`);

export async function followRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------ followed companies
  const followOut = async (r: any, ctx: { entitled: boolean; linked: boolean }) => ({
    id: r.id, company: r.company_name, ...pushState(r.push, ctx.entitled, ctx.linked),
    ...(await newCount({ kind: 'company', key: r.company_key }, new Date(r.last_seen_at))),
    last_seen_at: r.last_seen_at, created_at: r.created_at,
  });

  app.get('/v1/follows', async (request, reply) => {
    const user = await requireUser(request);
    const [{ rows }, ctx] = await Promise.all([
      pool.query('SELECT * FROM followed_companies WHERE user_id = $1 ORDER BY created_at DESC, id', [user.id]),
      pushContext(user.id),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { follows: await Promise.all(rows.map((r) => followOut(r, ctx))), max: MAX_FOLLOWS };
  });

  // Idempotent: following a company again returns the existing follow (200) and applies `push` if given.
  app.post('/v1/follows', {
    schema: {
      body: {
        type: 'object', required: ['company'], additionalProperties: false,
        properties: { company: { type: 'string', minLength: 1, maxLength: 120 }, push: { type: 'boolean' } },
      },
    },
  }, async (request, reply) => {
    const user = await requireUser(request);
    const b = request.body as { company: string; push?: boolean };
    const name = sanitizeText(b.company).replace(/\s+/g, ' ');
    const key = companyKey(name);
    if (!key) throw new SaasError(400, 'invalid_input', '`company` is empty.');
    let status = 200;
    let row = (await pool.query(
      'UPDATE followed_companies SET push = COALESCE($3::boolean, push) WHERE user_id = $1 AND company_key = $2 RETURNING *', [user.id, key, b.push ?? null]
    )).rows[0];
    if (!row) {
      // One statement, so two parallel follows cannot both pass the cap.
      row = (await pool.query(
        `INSERT INTO followed_companies (user_id, company_key, company_name, push)
         SELECT $1, $2::text, $3::text, $4::boolean WHERE (SELECT count(*) FROM followed_companies WHERE user_id = $1) < ${MAX_FOLLOWS}
         ON CONFLICT (user_id, company_key) DO NOTHING RETURNING *`,
        [user.id, key, name, b.push ?? true]
      )).rows[0];
      status = 201;
    }
    if (!row) {
      row = (await pool.query('SELECT * FROM followed_companies WHERE user_id = $1 AND company_key = $2', [user.id, key])).rows[0]; // lost a race to the same follow
      status = 200;
    }
    if (!row) throw new SaasError(409, 'limit_reached', `You can follow up to ${MAX_FOLLOWS} companies. Unfollow one to follow another.`);
    return reply.code(status).send(await followOut(row, await pushContext(user.id)));
  });

  app.delete('/v1/follows/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    if (!isValidUuid(id)) throw notFound('Follow');
    const { rowCount } = await pool.query('DELETE FROM followed_companies WHERE id = $1 AND user_id = $2', [id, user.id]);
    if (!rowCount) throw notFound('Follow');
    return reply.code(204).send();
  });

  app.post('/v1/follows/:id/seen', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    if (!isValidUuid(id)) throw notFound('Follow');
    const { rowCount } = await pool.query('UPDATE followed_companies SET last_seen_at = now() WHERE id = $1 AND user_id = $2', [id, user.id]);
    if (!rowCount) throw notFound('Follow');
    return reply.code(204).send();
  });

  // ------------------------------------------------------------ saved-search alerts
  const alertOut = async (r: any, ctx: { entitled: boolean; linked: boolean }) => ({
    id: r.id, name: r.name, params: r.params, ...pushState(r.push, ctx.entitled, ctx.linked),
    ...(await newCount({ kind: 'search', params: r.params }, new Date(r.last_seen_at))),
    last_seen_at: r.last_seen_at, created_at: r.created_at,
  });

  function checkParams(params: Record<string, unknown>) {
    for (const [k, v] of Object.entries(params)) {
      const problem = paramProblem(k, v);
      if (problem) throw new SaasError(400, 'invalid_input', `\`params.${k}\` ${problem}.`);
    }
    if (!searchWhere(params)) {
      throw new SaasError(400, 'invalid_input', '`params` needs at least one filter that narrows jobs (for example `q`, `company`, `country` or `workplace_type`).');
    }
  }
  const paramsSchema = { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'array'] }, minProperties: 1, maxProperties: 40 };

  app.get('/v1/search-alerts', async (request, reply) => {
    const user = await requireUser(request);
    const [{ rows }, ctx] = await Promise.all([
      pool.query('SELECT * FROM search_alerts WHERE user_id = $1 ORDER BY created_at DESC, id', [user.id]),
      pushContext(user.id),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { alerts: await Promise.all(rows.map((r) => alertOut(r, ctx))), max: MAX_SEARCH_ALERTS };
  });

  app.post('/v1/search-alerts', {
    schema: {
      body: {
        type: 'object', required: ['params'], additionalProperties: false,
        properties: { name: { type: 'string', maxLength: 80 }, params: paramsSchema, push: { type: 'boolean' } },
      },
    },
  }, async (request, reply) => {
    const user = await requireUser(request);
    const b = request.body as { name?: string; params: Record<string, unknown>; push?: boolean };
    checkParams(b.params);
    const { rows } = await pool.query(
      `INSERT INTO search_alerts (user_id, name, params, push)
       SELECT $1, $2::text, $3::jsonb, $4::boolean WHERE (SELECT count(*) FROM search_alerts WHERE user_id = $1) < ${MAX_SEARCH_ALERTS}
       RETURNING *`,
      [user.id, sanitizeText(b.name) || null, JSON.stringify(b.params), b.push ?? true]
    );
    if (!rows[0]) throw new SaasError(409, 'limit_reached', `You can have up to ${MAX_SEARCH_ALERTS} search alerts. Delete one to add another.`);
    return reply.code(201).send(await alertOut(rows[0], await pushContext(user.id)));
  });

  app.patch('/v1/search-alerts/:id', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: { name: { type: ['string', 'null'], maxLength: 80 }, params: paramsSchema, push: { type: 'boolean' } },
      },
    },
  }, async (request) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    if (!isValidUuid(id)) throw notFound('Search alert');
    const b = request.body as { name?: string | null; params?: Record<string, unknown>; push?: boolean };
    if (b.params) checkParams(b.params);
    // New params are a new search: both clocks restart, so the old search's backlog is not alerted or counted.
    const { rows } = await pool.query(
      `UPDATE search_alerts SET
         name = CASE WHEN $3::boolean THEN $4::text ELSE name END,
         params = COALESCE($5::jsonb, params),
         push = COALESCE($6::boolean, push),
         last_checked_at = CASE WHEN $5::jsonb IS NULL THEN last_checked_at ELSE now() END,
         last_seen_at = CASE WHEN $5::jsonb IS NULL THEN last_seen_at ELSE now() END
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [id, user.id, b.name !== undefined, b.name === undefined ? null : sanitizeText(b.name) || null, b.params ? JSON.stringify(b.params) : null, b.push ?? null]
    );
    if (!rows[0]) throw notFound('Search alert');
    return alertOut(rows[0], await pushContext(user.id));
  });

  app.delete('/v1/search-alerts/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    if (!isValidUuid(id)) throw notFound('Search alert');
    const { rowCount } = await pool.query('DELETE FROM search_alerts WHERE id = $1 AND user_id = $2', [id, user.id]);
    if (!rowCount) throw notFound('Search alert');
    return reply.code(204).send();
  });

  app.post('/v1/search-alerts/:id/seen', async (request, reply) => {
    const user = await requireUser(request);
    const { id } = request.params as { id: string };
    if (!isValidUuid(id)) throw notFound('Search alert');
    const { rowCount } = await pool.query('UPDATE search_alerts SET last_seen_at = now() WHERE id = $1 AND user_id = $2', [id, user.id]);
    if (!rowCount) throw notFound('Search alert');
    return reply.code(204).send();
  });
}
