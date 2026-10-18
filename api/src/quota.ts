import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { config } from './config';
import { DB } from './db';
import { incrementCounter, redis } from './redis';
import { getTrustedClientIp, ipKey, isPrivateIp, secretEquals } from './app';
import { readCookie, sha256, SESSION_COOKIE } from './saas/session';
import { getSubscription } from './saas/billing';

/**
 * Daily row quota for GET /v1/jobs and GET /v1/jobs/:id (one row per detail): how many postings one principal may
 * receive per UTC day. Far above what a person reads, low enough that copying the index takes many accounts or
 * addresses. /v1/seo/* has its own, larger, per-address allowance (seoAnon): crawlers fetch many pages, and those
 * pages only carry an excerpt. Mutable for the tests.
 */
const envInt = (name: string, fallback: number) => {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
export const quotaLimits = {
  anon: envInt('QUOTA_ROWS_ANON', 1500),
  free: envInt('QUOTA_ROWS_FREE', 5000),
  paid: envInt('QUOTA_ROWS_PAID', 20000),
  seoAnon: envInt('QUOTA_SEO_ANON', 3000),
};

const BUCKET = 'quota-rows';
export type Principal = { key: string; limit: number; bucket?: string };

/**
 * /v1/seo/*: every client by address, against seoAnon. ponytail: crawlers are not exempted, since telling a real
 * Googlebot from a claimed one needs a reverse-and-forward DNS check per address; add one if crawls hit the cap.
 */
export function seoPrincipalFor(request: FastifyRequest): Principal | null {
  const ip = getTrustedClientIp(request);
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
  if (secretEquals(request.headers['x-api-key'], config.nodeApiKey)) return null;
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
      return { key: `user:${row.user_id}`, limit: plan === 'pro' ? quotaLimits.paid : quotaLimits.free };
    }
  }
  const ip = getTrustedClientIp(request);
  if (!ip || isPrivateIp(ip)) return null;
  return { key: `ip:${ipKey(ip)}`, limit: quotaLimits.anon };
}

/** True when the principal has used its whole day. Redis down: false (fail open). */
export async function quotaExhausted(p: Principal | null, log: FastifyBaseLogger): Promise<boolean> {
  if (!p) return false;
  try {
    return Number(await redis.get(`ratelimit:${p.bucket ?? BUCKET}:${p.key}`)) >= p.limit;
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
