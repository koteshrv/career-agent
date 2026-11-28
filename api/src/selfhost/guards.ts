import { createHash, timingSafeEqual } from 'node:crypto';
import { hostName, TOKEN_PREFIX } from './env';

/**
 * Pure request guards of self-host mode (contract section 3; tests: test/selfhost-guards.pure.test.ts).
 */

/** DNS-rebinding guard: the Host header's name (port ignored) must be one of ALLOWED_HOSTS. */
export const hostAllowed = (host: string | undefined, allowed: string[]): boolean => {
  const name = hostName(host);
  return name !== '' && allowed.includes(name);
};

/** Constant-time string compare (sha256 first, so lengths never leak). Empty expected never matches. */
export function safeEqual(given: unknown, expected: string): boolean {
  if (!expected || typeof given !== 'string') return false;
  const d = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(d(given), d(expected));
}

/** The `cas_` token of `Authorization: Bearer cas_...`, or undefined. */
export function casBearer(authorization: string | string[] | undefined): string | undefined {
  return typeof authorization === 'string' && authorization.startsWith(`Bearer ${TOKEN_PREFIX}`) ? authorization.slice(7).trim() : undefined;
}

/**
 * Origin rule for state-changing requests. With a bearer token: no Origin (scripts) or the extension's. Otherwise
 * (cookie): the page's own origin, i.e. an http(s) Origin whose host:port equals the Host header.
 */
export function originAllowed(o: { origin?: string; host?: string; bearer: boolean; extensionId: string }): boolean {
  if (o.bearer) return !o.origin || o.origin === `chrome-extension://${o.extensionId}`;
  if (!o.origin || !o.host) return false;
  try {
    const u = new URL(o.origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.host === new URL(`http://${o.host}`).host;
  } catch {
    return false;
  }
}

/** Routes that do not exist in self-host mode (sign-up, OAuth, email, billing, referral, admin, ...): 404. */
export function blockedInSelfhost(method: string, url: string): boolean {
  // Matched on the decoded path (find-my-way decodes before routing, nginx forwards the raw URI): %XX decoded (so
  // %2f / %5c count as '/'), '\\' and '//' folded to '/', lower case. A path that does not decode is refused.
  let path: string;
  try { path = decodeURIComponent(url.split('?')[0]).replace(/[\\/]+/g, '/').toLowerCase(); } catch { return true; }
  if (path === '/v1/auth/session') return method !== 'GET' && method !== 'HEAD'; // GET is the web's session read
  if (method === 'DELETE' && path === '/v1/account') return true; // the one local user
  return BLOCKED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'));
}
const BLOCKED_PREFIXES = [
  '/v1/auth', '/v1/billing', '/v1/pricing', '/v1/referrals', '/v1/ref', '/v1/admin', '/v1/cron', '/v1/email', '/v1/digest',
  '/v1/telegram', '/v1/push', '/v1/account/node-tokens', '/v1/telemetry/selfhost',
];
