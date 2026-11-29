import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { config } from './config';
import { DB } from './db';
import { SELFHOST } from './selfhost/env';
import { incrementCounter, redis } from './redis';
import { getTrustedClientIp, ipKey, isPrivateIp, secretEquals } from './app';
import { readCookie, sha256, SESSION_COOKIE } from './saas/session';
import { getSubscription } from './saas/billing';

/**
 * Daily safety nets for GET /v1/jobs and GET /v1/jobs/:id, per principal per UTC day, far above what a person reads:
 *   - signed in: rows served (search rows plus one per detail), QUOTA_ROWS_FREE / QUOTA_ROWS_PAID;
 *   - signed out: the same, per address, QUOTA_ROWS_ANON (each search shows at most QUOTA_ANON_RESULTS).
 * The default feed (GET /v1/jobs/default, and /v1/jobs with no filters) is public and not counted. /v1/seo/* has its
 * own, larger, per-address allowance (seoAnon): crawlers fetch many pages, and those pages only carry an excerpt.
 * Mutable for the tests.
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
export const quotaLimits = {
  anon: envInt('QUOTA_ROWS_ANON', 1000),
  free: envInt('QUOTA_ROWS_FREE', 5000),
  paid: envInt('QUOTA_ROWS_PAID', 10000),
  seoAnon: envInt('QUOTA_SEO_ANON', 3000),
  anonIp: envInt('QUOTA_ROWS_ANON_IP', 10000),
};

/**
 * How deep one search (one set of filters) can page: offset + limit beyond the cap returns no more rows and
 * `capped: true`. Callers that are not counted at all (principalFor null) are not capped either. Mutable for the tests.
 */
export const resultCaps = {
  anon: envInt('QUOTA_ANON_RESULTS', 100),
  free: envInt('QUOTA_FREE_RESULTS', 100),
  pro: envInt('QUOTA_PRO_RESULTS', 100),
};

export type Tier = 'anon' | 'free' | 'pro';
/** What lifts a cap: signing in, upgrading, or (Pro) narrowing the search. */
export const CAP_REASON = { anon: 'sign_in', free: 'upgrade', pro: 'narrow' } as const;

const BUCKET = 'quota-rows';
export type Principal = { key: string; limit: number; bucket?: string; tier?: Tier; userId?: string; also?: Principal };

/** A hash of what the browser sends about itself, so people behind one shared address (mobile carrier, college, office) get a day each. */
const browserHash = (r: FastifyRequest) =>
  sha256(['user-agent', 'accept-language', 'sec-ch-ua', 'sec-ch-ua-platform', 'sec-ch-ua-mobile'].map((h) => String(r.headers[h] ?? '')).join('|')).slice(0, 16);

/**
 * /v1/seo/*: every client by address, against seoAnon. ponytail: crawlers are not exempted, since telling a real
 * Googlebot from a claimed one needs a reverse-and-forward DNS check per address; add one if crawls hit the cap.
 */
export function seoPrincipalFor(request: FastifyRequest): Principal | null {
  // The Pages Function proxies crawlers, so every one reaches us from its egress address; it passes the real one.
  const proxied = config.seoProxyKey && secretEquals(request.headers['x-seo-key'], config.seoProxyKey) ? request.headers['x-seo-ip'] : undefined;
  const ip = typeof proxied === 'string' && proxied ? proxied : getTrustedClientIp(request);
  if (!ip || isPrivateIp(ip)) return null;
  return { key: `ip:${ipKey(ip)}`, limit: quotaLimits.seoAnon, bucket: 'quota-seo' };
}

/** A response counted against an account must not sit in a shared cache; an anonymous one may. */
export const cacheControlFor = (p: Principal | null) =>
  p?.key.startsWith('user:') ? 'private, max-age=300' : 'public, max-age=300';

export function secondsToUtcMidnight(now = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/**
 * Who a search counts against: the signed-in user (ca_session cookie), else the trusted client IP. null means not
 * counted: the seeder (NODE_API_KEY), or no trusted public address (local development, other containers), the same
 * rule as the rate limits. The session is looked up read-only: requireUser would slide its expiry and re-set the
 * cookie, and a Set-Cookie must never ride on this publicly cacheable response.
 */
export async function principalFor(request: FastifyRequest): Promise<Principal | null> {
  if (SELFHOST) return null; // one local user: nothing to count
  if (secretEquals(request.headers['x-api-key'], config.nodeApiKey) || secretEquals(request.headers['x-api-key'], config.loadtestApiKey)) return null;
  // A self-hosted install's node token counts against its owner's quota, so minting tokens can't unlock bulk copying.
  const nodeToken = request.headers['x-node-token'];
  const token = readCookie(request, SESSION_COOKIE);
  if (typeof nodeToken === 'string' || token) {
    const row = typeof nodeToken === 'string'
      ? await DB.prepare(
          `SELECT t.user_id FROM node_tokens t JOIN users u ON u.id = t.user_id
           WHERE t.token_hash = ? AND u.deleted_at IS NULL`
        ).bind(sha256(nodeToken)).first<{ user_id: string }>()
      : await DB.prepare(
          `SELECT s.user_id FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.id = ? AND s.expires_at > NOW() AND u.deleted_at IS NULL`
        ).bind(sha256(token!)).first<{ user_id: string }>();
    if (row) {
      const { plan } = await getSubscription(row.user_id);
      const tier = plan === 'pro' ? 'pro' : 'free';
      return { key: `user:${row.user_id}`, limit: tier === 'pro' ? quotaLimits.paid : quotaLimits.free, tier, userId: row.user_id };
    }
  }
  const ip = getTrustedClientIp(request);
  if (!ip || isPrivateIp(ip)) return null;
  // Per address and browser, under a looser per-address ceiling: sending a different User-Agent each time resets the first, not the second.
  return {
    key: `ip:${ipKey(ip)}:${browserHash(request)}`, limit: quotaLimits.anon, tier: 'anon',
    also: { key: `ip:${ipKey(ip)}`, limit: quotaLimits.anonIp, tier: 'anon' },
  };
}

/** True when the principal has used its whole day. Redis down: false (fail open). */
export async function quotaExhausted(p: Principal | null, log: FastifyBaseLogger): Promise<boolean> {
  if (!p) return false;
  try {
    for (const q of [p, p.also]) if (q && Number(await redis.get(`ratelimit:${q.bucket ?? BUCKET}:${q.key}`)) >= q.limit) return true;
    return false;
  } catch (err) {
    log.warn({ err }, 'Quota store unavailable, allowing search');
    return false;
  }
}

/**
 * Counts the rows just served. The counter expires at UTC midnight. Logs once when a principal crosses 80%, so a
 * cloning attempt shows up before it is cut off. A request that starts under the quota is served in full, so a
 * principal can end up at most one page over.
 */
export async function chargeQuota(p: Principal | null, rows: number, log: FastifyBaseLogger): Promise<void> {
  if (!p || rows <= 0) return;
  if (p.also) await chargeQuota(p.also, rows, log);
  try {
    const used = await incrementCounter(p.key, secondsToUtcMidnight(), p.bucket ?? BUCKET, rows);
    const mark = Math.ceil(p.limit * 0.8);
    if (used >= mark && used - rows < mark) {
      log.info({ principal: p.key, used, limit: p.limit }, 'Search quota 80% used');
    }
  } catch (err) {
    log.warn({ err }, 'Quota store unavailable, search not counted');
  }
}
