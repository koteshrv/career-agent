import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { DB } from '../db';
import { hashClientIp, getTrustedClientIp } from '../app';
import { getSubscription } from './billing';
import { entitlementsFor, getUsage } from './credits';

// Shapes the web client reads (career-agent-web src/lib/saas/types.ts).
export type PlanId = 'free' | 'pro';
// Only features with a route behind them: an entitlement the API cannot
// serve is a promise to the client it has to break. ai_requests.feature is a
// plain text column, so rows logged under a retired name stay readable.
export type Feature = 'ai_evaluate' | 'ai_drafts' | 'ai_resume_import';
export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  signInMethod?: 'email' | 'google' | 'github';
  createdAt: string;
}
export interface Subscription {
  plan: PlanId;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';
  interval: 'month' | 'year' | null;
  currency: 'INR' | 'USD' | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  provider: 'razorpay' | 'stripe' | null;
  /** A renewal failed and the provider is retrying: the web shows a "fix your payment" banner. */
  pastDue: boolean;
}
export interface Usage { creditsIncluded: number; creditsUsed: number; resetsAt: string | null }
export interface Session { user: User; subscription: Subscription; usage: Usage; entitlements: Feature[] }

/**
 * An error the SaaS error handler (src/saas/index.ts) turns into
 * `{ error, code }`. `error` is shown to end users verbatim.
 */
export class SaasError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public retryAfter?: number) {
    super(message);
  }
}

export const SESSION_COOKIE = 'ca_session';
const DAY_SECS = 86_400;
const SESSION_SECS = 30 * DAY_SECS;
const SESSION_CAP = '90 days';

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');

export function clientIp(request: FastifyRequest): string {
  return getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
}

export function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function setCookie(reply: FastifyReply, name: string, value: string, maxAge: number, path = '/'): void {
  const secure = config.cookieSecure ? '; Secure' : '';
  reply.header('set-cookie', `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=${config.cookieSameSite}${secure}`);
}

// Per-request state: the resolved user, and a sliding refresh whose cookie
// the onSend hook in index.ts re-sets.
const resolved = new WeakMap<FastifyRequest, { id: string; email: string }>();
const refreshed = new WeakMap<FastifyRequest, { token: string; maxAge: number }>();

/** Starts a new session for `userId`, ending the one the request came with (no fixation). */
export async function createSession(request: FastifyRequest, reply: FastifyReply, userId: string): Promise<void> {
  await deleteSessionRow(request);
  // Expired rows are never read again; sign-in is rare enough to sweep them here.
  await DB.prepare('DELETE FROM sessions WHERE expires_at < NOW()').run();
  const token = randomToken();
  const ua = request.headers['user-agent'];
  await DB.prepare(
    `INSERT INTO sessions (id, user_id, expires_at, user_agent, ip_hash) VALUES (?, ?, NOW() + INTERVAL '30 days', ?, ?)`
  ).bind(sha256(token), userId, typeof ua === 'string' ? ua.slice(0, 256) : null, hashClientIp(clientIp(request))).run();
  setCookie(reply, SESSION_COOKIE, token, SESSION_SECS);
}

/** Deletes the request's session row (if any) and clears the cookie. */
export async function endSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await deleteSessionRow(request);
  clearSessionCookie(request, reply);
}

async function deleteSessionRow(request: FastifyRequest): Promise<void> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sha256(token)).run();
}

export function clearSessionCookie(request: FastifyRequest, reply: FastifyReply): void {
  refreshed.delete(request);
  setCookie(reply, SESSION_COOKIE, '', 0);
}

/**
 * The signed-in user, or a 401 `unauthenticated`. Slides the 30-day expiry
 * forward at most once a day, never past 90 days from sign-in.
 */
export async function requireUser(request: FastifyRequest): Promise<{ id: string; email: string }> {
  const cached = resolved.get(request);
  if (cached) return cached;
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) throw new SaasError(401, 'unauthenticated', 'Please sign in.');
  const id = sha256(token);
  const row = await DB.prepare(
    `SELECT s.user_id, u.email, s.last_seen_at < NOW() - INTERVAL '1 day' AS stale
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > NOW() AND u.deleted_at IS NULL`
  ).bind(id).first<{ user_id: string; email: string; stale: boolean }>();
  if (!row) throw new SaasError(401, 'unauthenticated', 'Your session has expired. Please sign in again.');
  if (row.stale) {
    const updated = await DB.prepare(
      `UPDATE sessions SET last_seen_at = NOW(),
         expires_at = LEAST(NOW() + INTERVAL '30 days', created_at + INTERVAL '${SESSION_CAP}')
       WHERE id = ? RETURNING EXTRACT(EPOCH FROM expires_at - NOW())::int AS secs`
    ).bind(id).first<{ secs: number }>();
    if (updated && updated.secs > 0) refreshed.set(request, { token, maxAge: updated.secs });
  }
  const user = { id: row.user_id, email: row.email };
  resolved.set(request, user);
  return user;
}

/** onSend: re-sets the cookie when requireUser slid the session's expiry. */
export function applySessionRefresh(request: FastifyRequest, reply: FastifyReply): void {
  const r = refreshed.get(request);
  if (r) setCookie(reply, SESSION_COOKIE, r.token, r.maxAge);
}

export async function getSessionPayload(userId: string): Promise<Session> {
  const [u, subscription, usage] = await Promise.all([
    DB.prepare('SELECT id, email, name, avatar_url, email_verified, sign_in_method, created_at FROM users WHERE id = ?')
      .bind(userId)
      .first<any>(),
    getSubscription(userId),
    getUsage(userId),
  ]);
  if (!u) throw new SaasError(401, 'unauthenticated', 'Please sign in.');
  return {
    user: {
      id: u.id,
      email: u.email,
      name: u.name,
      avatarUrl: u.avatar_url,
      emailVerified: u.email_verified,
      ...(u.sign_in_method ? { signInMethod: u.sign_in_method } : {}),
      createdAt: new Date(u.created_at).toISOString(),
    },
    subscription,
    usage,
    entitlements: entitlementsFor(subscription.plan),
  };
}
