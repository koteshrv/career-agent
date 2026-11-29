import type { FastifyRequest } from 'fastify';
import { getTrustedClientIp } from '../app';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { selfhost } from './env';
import { casBearer, dockerGateways, isLocalPeer, plainIp, safeEqual } from './guards';

/** The one user of a self-host install, created at boot (src/selfhost/boot.ts). */
export const LOCAL_USER = { id: '00000000-0000-4000-8000-000000000001', email: 'local@selfhost.invalid' } as const;

const FAIL_MAX = 20;
const FAIL_WINDOW_SECS = 600;

class AuthError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public retryAfter?: number) { super(message); }
}

/** The client's address: X-Real-IP from the web's nginx (TRUSTED_IP_HEADER), else the socket's. */
export const clientIp = (request: FastifyRequest) => plainIp(getTrustedClientIp(request) || request.ip || '');

// Gateways of this container's networks, read once: a browser on the host reaches nginx from one of them.
let gateways: string[] | null = null;
const localGateways = () => {
  if (gateways) return gateways;
  let route = '';
  try { route = readFileSync('/proc/net/route', 'utf-8'); } catch { /* not Linux */ }
  return (gateways = dockerGateways(networkInterfaces() as any, route));
};

/**
 * Without SELFHOST_PASSWORD only this computer may sign in or use the token: loopback or a Docker gateway, never a LAN
 * or routed peer (security review M2). With Docker Desktop every client appears from its VM gateway, so set a password
 * there (docs/SELFHOST.md).
 */
export function requireLocalWithoutPassword(request: FastifyRequest): void {
  if (!selfhost || selfhost.password) return;
  if (!isLocalPeer(clientIp(request), localGateways())) {
    throw new AuthError(403, 'password_required', 'This server only accepts this computer. To use it from another device, set SELFHOST_PASSWORD.');
  }
}

// Failed logins and tokens per client, in memory: one api process, and no Redis outage can turn the limit off.
// ponytail: per-process map, capped at 10,000 clients; move to Redis with a local fallback if the api ever scales out.
const failures = new Map<string, { n: number; until: number }>();
export const resetAuthFailures = () => failures.clear();

/** 429 once a client has failed FAIL_MAX times in the window. */
export function checkAuthFailures(request: FastifyRequest, now = Date.now()): void {
  const f = failures.get(clientIp(request));
  if (f && f.until > now && f.n >= FAIL_MAX) {
    throw new AuthError(429, 'rate_limited', 'Too many failed sign-in attempts. Wait a few minutes.', Math.ceil((f.until - now) / 1000));
  }
}
export function noteAuthFailure(request: FastifyRequest, now = Date.now()): void {
  const key = clientIp(request);
  const f = failures.get(key);
  if (f && f.until > now) { f.n++; return; }
  if (failures.size >= 10_000) for (const [k, v] of failures) if (v.until <= now) failures.delete(k);
  if (failures.size < 10_000) failures.set(key, { n: 1, until: now + FAIL_WINDOW_SECS * 1000 });
}

/**
 * The local user when the request carries `Authorization: Bearer cas_...` matching the install token; undefined when
 * it carries none; 401 when it is wrong (counted per client, 429 past the limit).
 */
export async function selfhostBearerUser(request: FastifyRequest): Promise<{ id: string; email: string } | undefined> {
  const token = casBearer(request.headers.authorization);
  if (token === undefined || !selfhost) return undefined;
  requireLocalWithoutPassword(request);
  checkAuthFailures(request);
  if (safeEqual(token, selfhost.token)) return { ...LOCAL_USER };
  noteAuthFailure(request);
  throw new AuthError(401, 'unauthenticated', 'The token is not valid. Copy it again from Settings > Self-host.');
}

/** The password check of POST /v1/selfhost/login (SELFHOST_PASSWORD unset: true, for this computer only). */
export async function passwordOk(request: FastifyRequest, given: unknown): Promise<boolean> {
  requireLocalWithoutPassword(request);
  if (!selfhost?.password) return true;
  checkAuthFailures(request);
  if (safeEqual(given, selfhost.password)) return true;
  noteAuthFailure(request);
  return false;
}
