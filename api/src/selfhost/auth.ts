import type { FastifyRequest } from 'fastify';
import { getTrustedClientIp } from '../app';
import { incrementCounter, redis } from '../redis';
import { selfhost } from './env';
import { casBearer, safeEqual } from './guards';

/** The one user of a self-host install, created at boot (src/selfhost/boot.ts). */
export const LOCAL_USER = { id: '00000000-0000-4000-8000-000000000001', email: 'local@selfhost.invalid' } as const;

const FAIL_BUCKET = 'selfhost-auth-fail';
const FAIL_MAX = 20;
const FAIL_WINDOW_SECS = 600;

class AuthError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public retryAfter?: number) { super(message); }
}

// Per client: TRUSTED_IP_HEADER when set (the web's nginx sends X-Real-IP), else the socket address.
const clientKey = (request: FastifyRequest) => getTrustedClientIp(request) || request.ip || 'unknown';

/** 429 once a client has failed FAIL_MAX times in the window. Redis down: allowed. */
export async function checkAuthFailures(request: FastifyRequest): Promise<void> {
  const n = Number(await redis.get(`ratelimit:${FAIL_BUCKET}:${clientKey(request)}`).catch(() => 0));
  if (n >= FAIL_MAX) throw new AuthError(429, 'rate_limited', 'Too many failed sign-in attempts. Wait a few minutes.', FAIL_WINDOW_SECS);
}
export const noteAuthFailure = (request: FastifyRequest) =>
  incrementCounter(clientKey(request), FAIL_WINDOW_SECS, FAIL_BUCKET).catch(() => 0);

/**
 * The local user when the request carries `Authorization: Bearer cas_...` matching the install token; undefined when
 * it carries none; 401 when it is wrong (counted per client, 429 past the limit).
 */
export async function selfhostBearerUser(request: FastifyRequest): Promise<{ id: string; email: string } | undefined> {
  const token = casBearer(request.headers.authorization);
  if (token === undefined || !selfhost) return undefined;
  await checkAuthFailures(request);
  if (safeEqual(token, selfhost.token)) return { ...LOCAL_USER };
  await noteAuthFailure(request);
  throw new AuthError(401, 'unauthenticated', 'The token is not valid. Copy it again from Settings > Self-host.');
}

/** The password check of POST /v1/selfhost/login (SELFHOST_PASSWORD unset: always true). */
export async function passwordOk(request: FastifyRequest, given: unknown): Promise<boolean> {
  if (!selfhost?.password) return true;
  await checkAuthFailures(request);
  if (safeEqual(given, selfhost.password)) return true;
  await noteAuthFailure(request);
  return false;
}
