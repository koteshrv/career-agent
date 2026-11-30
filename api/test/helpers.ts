import http from 'node:http';
import { afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { desiredMeiliSettings, jobToMeiliDoc, IN_SCOPE_SQL } from '../src/meili';
import { INDIA_PLACE_SQL_RE, hashClientIp } from '../src/app';

/**
 * Shared test helpers.
 *
 * Reader token. Public routes sit behind `app.authenticate`: a reader JWT bound to the client address, or the node key. The
 * test files that read /v1/jobs and friends add `authHook(app)` (an onRequest hook, like a browser's Authorization header);
 * a test that checks the signed-out answer sends `authorization: ''`, which the hook leaves alone.
 *
 * Meilisearch. Free text and sector searches are answered by Meilisearch only (no Postgres fallback), so the files that
 * search run against a real one (`MEILI_TEST_URL`, default http://localhost:7700; CI starts a service container) through
 * `useMeili(app)`. It points the app at the test index and re-indexes before a request when the jobs table changed since
 * the last one, so a test just seeds rows with SQL and searches. Its own Postgres pool and plain `http` keep it out of the
 * way of tests that count `pool.query` or `fetch` calls.
 */

export const MEILI_TEST_INDEX = 'jobs_test';
const MEILI_URL = (process.env.MEILI_TEST_URL || 'http://localhost:7700').replace(/\/+$/, '');

/** A reader token, like the one POST /v1/auth/session mints after the Turnstile check, bound to `ip` when given (as the hash the API stores). */
export function readerToken(app: FastifyInstance, ip?: string): string {
  return (app as any).jwt.sign({ human: true, ...(ip ? { ip: hashClientIp(ip) } : {}) }, { expiresIn: '1h' });
}

/**
 * Sends a reader token on every request that does not carry its own Authorization header (`''` = none on purpose). The token
 * belongs to the address the request comes from, the one in TRUSTED_IP_HEADER, as a browser's does.
 */
export function authHook(app: FastifyInstance): void {
  const tokens = new Map<string, string>();
  app.addHook('onRequest', async (request) => {
    if (request.headers.authorization === '') {
      delete request.headers.authorization;
      return;
    }
    if (request.headers.authorization) return;
    const ip = request.headers[process.env.TRUSTED_IP_HEADER!];
    const key = typeof ip === 'string' ? ip : '';
    if (!tokens.has(key)) tokens.set(key, readerToken(app, key || undefined));
    request.headers.authorization = `Bearer ${tokens.get(key)}`;
  });
}

function meili(method: string, path: string, body?: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(`${MEILI_URL}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) },
    }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        if ((res.statusCode ?? 500) >= 400) return reject(new Error(`Meilisearch ${method} ${path}: ${res.statusCode} ${text.slice(0, 200)}`));
        resolve(text ? JSON.parse(text) : {});
      });
    });
    req.on('error', (e) => reject(new Error(`Meilisearch is not reachable at ${MEILI_URL} (set MEILI_TEST_URL): ${e.message}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

async function settled(taskUid: number): Promise<void> {
  for (let i = 0; i < 600; i++) {
    const t = await meili('GET', `/tasks/${taskUid}`);
    if (t.status === 'succeeded') return;
    if (t.status === 'failed' || t.status === 'canceled') throw new Error(`Meilisearch task ${taskUid} ${t.status}: ${JSON.stringify(t.error)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Meilisearch task ${taskUid} did not finish`);
}

// The same description expression and scope the sync worker uses (src/meili/sync.ts).
const DESC_SQL = `LEFT(REGEXP_REPLACE(LEFT(COALESCE(j.cleaned_description, j.raw_description, ''), 20000), '\\s+', ' ', 'g'), 10000)`;

export function useMeili(app: FastifyInstance): void {
  process.env.MEILI_URL = MEILI_URL;
  process.env.MEILI_INDEX = MEILI_TEST_INDEX;
  process.env.MEILI_SEARCH_INDEX = MEILI_TEST_INDEX;
  // Never created: a search outside India throws here and takes the documented Postgres full-text fallback.
  process.env.MEILI_WORLD_INDEX = `${MEILI_TEST_INDEX}_world`;

  const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  let ready: Promise<void> | null = null;
  let last = '';

  const prepare = () => (ready ??= (async () => {
    await meili('POST', '/indexes', { uid: MEILI_TEST_INDEX, primaryKey: 'id' }).then((t) => settled(t.taskUid)).catch((e) => {
      if (!/index_already_exists|already exists/.test(String(e.message)) && !/ 409 /.test(String(e.message))) throw e;
    });
    await settled((await meili('PATCH', `/indexes/${MEILI_TEST_INDEX}/settings`, desiredMeiliSettings())).taskUid);
  })());

  async function sync(): Promise<void> {
    await prepare();
    const { rows: sig } = await db.query(`SELECT md5(COALESCE(string_agg(md5(j::text), '' ORDER BY j.id), '')) AS h FROM jobs j`);
    if (sig[0].h === last) return;
    const { rows } = await db.query(
      `SELECT j.id, j.title, j.company, j.location,
              CASE WHEN j.country_code IS NULL THEN 'IN' ELSE j.country_code END AS country_code, j.workplace_type, j.employment_type,
              j.seniority, j.job_category, j.yoe_min, j.yoe_max, j.skills, j.cities, j.status, j.is_flagged, j.hidden_reason, j.updated_at,
              EXTRACT(EPOCH FROM COALESCE(j.posted_at, j.created_at))::bigint AS posted, ${DESC_SQL} AS "desc"
       FROM jobs j
       WHERE j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND ${IN_SCOPE_SQL('$1')}`,
      [INDIA_PLACE_SQL_RE]);
    await settled((await meili('DELETE', `/indexes/${MEILI_TEST_INDEX}/documents`)).taskUid);
    if (rows.length > 0) await settled((await meili('POST', `/indexes/${MEILI_TEST_INDEX}/documents?primaryKey=id`, rows.map(jobToMeiliDoc))).taskUid);
    last = sig[0].h;
  }

  app.addHook('onRequest', async () => {
    await sync();
  });
  afterAll(async () => {
    await db.end();
  });
}

/** resetWarm() empties the in-process warm cache only; its Redis copy (warm:*) would serve the old answer to the next request. */
export async function resetWarmEverywhere(): Promise<void> {
  const [{ resetWarm, REDIS_KEY_PREFIX }, { redis }] = await Promise.all([import('../src/warm'), import('../src/redis')]);
  resetWarm();
  const keys = await redis.keys(`${REDIS_KEY_PREFIX}*`);
  if (keys.length > 0) await redis.del(...keys);
}
