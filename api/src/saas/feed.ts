import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { incrementCounter, redis } from '../redis';
import { secondsToUtcMidnight } from '../quota';
import { getSubscription } from './billing';
import { SaasError, sha256 } from './session';

/**
 * GET /v1/feed/jobs: the index as a change stream for self-hosted installs, authenticated by a node token
 * (x-node-token) only. Rows come in (updated_at, id) order after an opaque cursor; jobs that closed or were flagged
 * since come as tombstones ({ id, status: 'closed' }) so a copy can drop them. Every full row counts against the
 * token owner's daily feed quota, separate from the browse quota in src/quota.ts; tombstones carry no content and are
 * free. There is no other bulk path: past the quota the answer is 429 until UTC midnight.
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
/** Mutable for the tests. */
export const feedLimits = {
  free: envInt('QUOTA_FEED_FREE', 3000),
  paid: envInt('QUOTA_FEED_PAID', 30000),
  // ponytail: rows younger than this are held back, so a writer transaction that commits late (its updated_at is its
  // start time) cannot land behind a cursor that already passed it. Raise it if the seeder's batches run longer.
  lagSeconds: 60,
};
const PAGE_MAX = 500;
const BUCKET = 'quota-feed';
const REMOTE_REGIONS: Record<string, string[]> = { india: [], apac: ['APAC'] };

type Cursor = [string, string];

export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

export function decodeCursor(raw: unknown): Cursor | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString());
    const ok = Array.isArray(c) && c.length === 2 && !Number.isNaN(Date.parse(c[0])) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c[1]);
    return ok ? [c[0], c[1]] : null;
  } catch {
    return null;
  }
}

/** The account behind a live node token (bumping last_used_at at most every five minutes), else null. */
async function tokenOwner(token: unknown): Promise<string | null> {
  if (typeof token !== 'string' || !token || token.length > 200) return null;
  const { rows } = await pool.query(
    `SELECT t.id, t.user_id, t.last_used_at IS NULL OR t.last_used_at < now() - INTERVAL '5 minutes' AS stale
     FROM node_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND u.deleted_at IS NULL`,
    [sha256(token)]
  );
  if (!rows[0]) return null;
  if (rows[0].stale) await pool.query('UPDATE node_tokens SET last_used_at = now() WHERE id = $1', [rows[0].id]);
  return rows[0].user_id;
}

const bad = (message: string) => new SaasError(400, 'invalid_input', message);

export async function feedRoutes(app: FastifyInstance) {
  app.get('/v1/feed/jobs', async (request, reply) => {
    const userId = await tokenOwner(request.headers['x-node-token']);
    if (!userId) {
      throw new SaasError(401, 'unauthenticated', 'Send a node token in x-node-token. Create one at careeragent.fyi/account.');
    }
    const q = (request.query ?? {}) as Record<string, unknown>;

    const limitParam = parseInt(String(q.limit ?? PAGE_MAX), 10);
    let limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : PAGE_MAX, 1), PAGE_MAX);
    const cursor = q.cursor === undefined || q.cursor === '' ? null : decodeCursor(q.cursor);
    if (q.cursor && !cursor) throw bad('The cursor is not valid. Start again without one.');
    const sinceMs = q.since === undefined || q.since === '' ? null : Date.parse(String(q.since));
    if (sinceMs !== null && Number.isNaN(sinceMs)) throw bad('since must be an ISO 8601 time.');
    const countries = [...new Set(String(q.countries ?? '').toUpperCase().split(',').map((c) => c.trim()).filter(Boolean))];
    if (countries.length > 20 || countries.some((c) => !/^[A-Z]{2}$/.test(c))) {
      throw bad('countries must be two-letter ISO codes, e.g. IN,SG (at most 20).');
    }
    const remote = q.remote ? String(q.remote) : null;
    if (remote && remote !== 'worldwide' && !(remote in REMOTE_REGIONS)) throw bad('remote must be india, apac or worldwide.');

    const { plan } = await getSubscription(userId);
    const quota = plan === 'pro' ? feedLimits.paid : feedLimits.free;
    const counter = `ratelimit:${BUCKET}:user:${userId}`;
    let used = 0;
    try {
      used = Number(await redis.get(counter)) || 0;
    } catch (err) {
      request.log.warn({ err }, 'Quota store unavailable, serving the feed');
    }
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Quota-Limit', quota);
    if (used >= quota) {
      reply.header('X-Quota-Remaining', 0);
      const wait = secondsToUtcMidnight();
      throw new SaasError(429, 'daily_quota', `Daily feed limit reached (${quota.toLocaleString('en-US')} jobs a day). It resets at midnight UTC.`, wait);
    }
    limit = Math.min(limit, quota - used);

    const params: unknown[] = [feedLimits.lagSeconds];
    const p = (v: unknown) => `$${params.push(v)}`;
    const active = `(status = 'active' AND is_flagged IS NOT TRUE)`;
    let where = `updated_at <= now() - make_interval(secs => $1)`;
    if (cursor) where += ` AND (updated_at, id) > (${p(cursor[0])}::timestamptz, ${p(cursor[1])}::uuid)`;
    if (sinceMs !== null) where += ` AND updated_at >= ${p(new Date(sinceMs).toISOString())}::timestamptz`;
    // A first pull (no cursor) has nothing to drop, so it gets open jobs only.
    if (!cursor) where += ` AND ${active}`;
    const geo: string[] = [];
    if (countries.length) geo.push(`country_code = ANY(${p(countries)}::text[])`);
    // Same reading of a remote region as the hosted matcher (openToSql in matching.ts): a remote job with neither a
    // country nor a remote_region is open to anyone.
    if (remote === 'worldwide') geo.push(`workplace_type = 'remote'`);
    else if (remote) {
      geo.push(`(workplace_type = 'remote' AND (country_code = 'IN' OR (country_code IS NULL AND
        (structured_metadata->>'remote_region' IS NULL OR structured_metadata->>'remote_region' = ANY(${p(REMOTE_REGIONS[remote])}::text[])))))`);
    }
    if (geo.length) where += ` AND (${geo.join(' OR ')})`;

    const { rows } = await pool.query(
      `SELECT id, ${active} AS open, company, title, location, country_code, workplace_type,
              COALESCE(apply_url, url) AS url, posted_at,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
              CASE WHEN ${active} THEN COALESCE(raw_description, cleaned_description) END AS raw_description,
              CASE WHEN ${active} THEN structured_metadata END AS structured_metadata
       FROM jobs WHERE ${where}
       ORDER BY updated_at, id
       LIMIT ${p(limit + 1)}`,
      params
    );
    const page = rows.slice(0, limit);
    const jobs = page.map(({ open, ...r }) => (open ? { ...r, status: 'active' } : { id: r.id, status: 'closed' }));
    const served = page.filter((r) => r.open).length;

    if (served > 0) {
      try {
        const now = await incrementCounter(`user:${userId}`, secondsToUtcMidnight(), BUCKET, served);
        const mark = Math.ceil(quota * 0.8);
        if (now >= mark && now - served < mark) {
          request.log.info({ principal: `user:${userId}`, used: now, limit: quota }, 'Feed quota 80% used');
        }
        used = now;
      } catch (err) {
        request.log.warn({ err }, 'Quota store unavailable, feed rows not counted');
        used += served;
      }
    }
    reply.header('X-Quota-Remaining', Math.max(quota - used, 0));

    const last = page[page.length - 1];
    return {
      jobs,
      next_cursor: last ? encodeCursor([last.updated_at, last.id]) : cursor ? encodeCursor(cursor) : null,
      has_more: rows.length > limit,
    };
  });
}
