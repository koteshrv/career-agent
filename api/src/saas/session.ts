import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { DB } from '../db';
import { emit } from '../events';
import { hashClientIp, getTrustedClientIp, isValidUuid, secretEquals } from '../app';
import { getSubscription } from './billing';
import { accountFor, entitlementsFor, getUsage, type CreditKind } from './credits';
import { SELFHOST } from '../selfhost/env';
import { selfhostBearerUser } from '../selfhost/auth';

// Shapes the web client reads (career-agent-web src/lib/saas/types.ts).
// Two paid plans: plus and pro (legacy basic is read as pro).
export type PlanId = 'free' | 'plus' | 'pro';
// Features and entitlements: AI features shared by plus and pro; instant_alerts is pro only.
export type Feature = 'ai_evaluate' | 'ai_drafts' | 'ai_resume_import' | 'ai_tailor' | 'instant_alerts';
export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  /** Present (true) only for an address in ADMIN_EMAILS: the web shows the /admin link. */
  signInMethod?: 'email' | 'google' | 'github';
  createdAt: string;
}
export interface Subscription {
  plan: PlanId;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';
  interval: 'month' | 'quarter' | 'year' | null; // 'year': legacy, no longer sold
  currency: 'INR' | 'USD' | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  provider: 'razorpay' | 'stripe' | null;
  /** A renewal failed and the provider is retrying: the web shows a "fix your payment" banner. */
  pastDue: boolean;
  /** A one-time payment (no auto-renew): Pro ends at currentPeriodEnd unless the user pays again. */
  once: boolean;
  /** A plan switch recorded on the row before there was one paid plan; only older rows have it. */
  nextPlan: PlanId | null;
  /** AI credits a month this pass was sold with (200 since the single plan); absent on a pass bought before (its plan's legacy value). */
  credits?: number | null;
}
/**
 * The monthly AI credit pool (src/saas/credits.ts); `used` may be fractional (an answer is 0.25). creditsIncluded /
 * creditsUsed / resetsAt are the same numbers in the shape older web builds read.
 */
export interface Usage {
  period_start: string;
  resets_at: string;
  /** bonus: referral credits left on top of the pool (no monthly reset), the earliest expiring at bonus_expires_at. */
  credits: { used: number; limit: number; bonus: number; bonus_expires_at: string | null };
  weights: Record<CreditKind, number>;
  creditsIncluded: number;
  creditsUsed: number;
  resetsAt: string | null;
}
/** selfhost / unlimited: true on a self-host install (SELFHOST=1): one local user, every feature, nothing billed. */
export interface Session { user: User; subscription: Subscription; usage: Usage; entitlements: Feature[]; selfhost?: true; unlimited?: true }

/**
 * An error the SaaS error handler (src/saas/index.ts) turns into
 * `{ error, code }`. `error` is shown to end users verbatim.
 */
export class SaasError extends Error {
  constructor(public statusCode: number, public code: string, message: string, public retryAfter?: number) {
    super(message);
  }
}

/** ADMIN_EMAILS (comma list, case-insensitive), read at call time; unset means nobody is the owner. */
export const adminEmails = () => (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

/**
 * Server-to-server door for the dashboard's ops-api: `x-admin-proxy-token` equal to ADMIN_PROXY_TOKEN (unset = off) plus
 * `x-admin-proxy-email` in ADMIN_EMAILS. Only from a private/loopback socket and never with `cf-connecting-ip`
 * (cloudflared sets it on every tunnelled request), so the internet cannot use it. `id` is null when that admin has no
 * users row; callers only use `email`.
 */
export function proxyAdmin(request: FastifyRequest): { id: string | null; email: string } | null {
  const want = process.env.ADMIN_PROXY_TOKEN;
  const token = request.headers['x-admin-proxy-token'];
  const email = request.headers['x-admin-proxy-email'];
  if (!want || typeof token !== 'string' || typeof email !== 'string') return null;
  const d = (s: string) => crypto.createHash('sha256').update(s).digest();
  if (!crypto.timingSafeEqual(d(token), d(want))) return null;
  if (request.headers['cf-connecting-ip']) return null;
  const addr = (request.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
  const priv = addr === '::1' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:)/i.test(addr);
  const e = email.trim().toLowerCase();
  return priv && adminEmails().includes(e) ? { id: null, email: e } : null;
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
/** The user a request already resolved (requireUser), without a lookup: for error logs. */
export const peekUser = (request: FastifyRequest): string | null => resolved.get(request)?.id ?? null;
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
  emit({ name: 'login', userId, req: request });
}

/** Deletes the request's session row (if any) and clears the cookie. */
export async function endSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const cookie = readCookie(request, SESSION_COOKIE);
  if (cookie) await DB.prepare('UPDATE users SET ext_epoch = ext_epoch + 1 WHERE id = (SELECT user_id FROM sessions WHERE id = ?)').bind(sha256(cookie)).run();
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
  // Self-host: the install token (Bearer cas_...) works on every route that takes a signed-in user.
  const local = SELFHOST ? await selfhostBearerUser(request) : undefined;
  if (local) { resolved.set(request, local); return local; }
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) throw new SaasError(401, 'unauthenticated', 'Please sign in.');
  const id = sha256(token);
  const row = await DB.prepare(
    `SELECT s.user_id, u.email, s.last_seen_at < NOW() - INTERVAL '1 day' AS stale, s.last_seen_at < NOW() - INTERVAL '5 minutes' AS touch
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > NOW() AND u.deleted_at IS NULL`
  ).bind(id).first<{ user_id: string; email: string; stale: boolean; touch: boolean }>();
  if (!row) throw new SaasError(401, 'unauthenticated', 'Your session has expired. Please sign in again.');
  if (row.stale) {
    const updated = await DB.prepare(
      `UPDATE sessions SET last_seen_at = NOW(),
         expires_at = LEAST(NOW() + INTERVAL '30 days', created_at + INTERVAL '${SESSION_CAP}')
       WHERE id = ? RETURNING EXTRACT(EPOCH FROM expires_at - NOW())::int AS secs`
    ).bind(id).first<{ secs: number }>();
    if (updated && updated.secs > 0) refreshed.set(request, { token, maxAge: updated.secs });
  } else if (row.touch) {
    // Last-seen only (the cookie and expiry still renew daily): keeps the admin live strip and users table honest.
    void DB.prepare(`UPDATE sessions SET last_seen_at = NOW() WHERE id = ?`).bind(id).run().catch(() => {});
  }
  const user = { id: row.user_id, email: row.email };
  resolved.set(request, user);
  return user;
}

// ---------------------------------------------------------------- signed tokens

/** HMAC over `parts`, scoped by `purpose` so a token minted for one use never verifies for another. */
const signParts = (purpose: string, ...parts: string[]) =>
  crypto.createHmac('sha256', config.jwtSecret).update([purpose, ...parts].join(':')).digest('base64url');

/** `<userId>.<exp>.<sig>`, valid for `ttlSecs`. `scope` names what it grants (e.g. 'ext', 'file:resume:<id>'). */
export function mintToken(scope: string, userId: string, ttlSecs: number, now = Date.now()): { token: string; expiresAt: string } {
  const exp = String(Math.floor(now / 1000) + ttlSecs);
  return { token: `${userId}.${exp}.${signParts(scope, userId, exp)}`, expiresAt: new Date(Number(exp) * 1000).toISOString() };
}

/** The user id a mintToken() token was issued to for `scope`, or null when forged or expired. */
export function verifyToken(scope: string, token: unknown, now = Date.now()): string | null {
  if (typeof token !== 'string' || token.length > 300) return null;
  const [userId, exp, sig, extra] = token.split('.');
  if (extra !== undefined || !isValidUuid(userId) || !(Number(exp) * 1000 > now)) return null;
  return secretEquals(sig, signParts(scope, userId, exp)) ? userId.toLowerCase() : null;
}

/**
 * The extension's credential: `Authorization: Bearer cae_<token>`, minted by POST /v1/auth/extension-token for the
 * signed-in web app, which hands it to the extension over the externally_connectable bridge. ponytail: stateless, so
 * signing out bumps users.ext_epoch, which revokes it, as does deleting the account.
 */
/** Epoch 0 keeps the original 'ext' scope so tokens already issued stay valid until the owner signs out. */
export const extScope = (epoch: number) => (epoch ? `ext:${epoch}` : 'ext');

/** A fresh extension token for the user, signed with their current epoch. */
export async function mintExtensionToken(userId: string): Promise<{ token: string; expiresAt: string }> {
  const row = await DB.prepare('SELECT ext_epoch FROM users WHERE id = ?').bind(userId).first<{ ext_epoch: number }>();
  return mintToken(extScope(row?.ext_epoch ?? 0), userId, EXT_TOKEN_SECS);
}

export const EXT_TOKEN_PREFIX = 'cae_';
export const EXT_TOKEN_SECS = 7 * DAY_SECS;

export function extensionBearer(request: FastifyRequest): string | undefined {
  const h = request.headers.authorization;
  return typeof h === 'string' && h.startsWith(`Bearer ${EXT_TOKEN_PREFIX}`) ? h.slice(7 + EXT_TOKEN_PREFIX.length) : undefined;
}

/**
 * requireUser, or the extension's bearer token when the request carries one. With a bearer the cookie is ignored,
 * which is why the CSRF hook may skip the Origin check for these requests.
 */
export async function requireUserOrExtension(request: FastifyRequest): Promise<{ id: string; email: string }> {
  const bearer = extensionBearer(request);
  if (bearer === undefined) return requireUser(request);
  const cached = resolved.get(request);
  if (cached) return cached;
  const claimed = bearer.split('.')[0];
  const found = isValidUuid(claimed)
    ? await DB.prepare('SELECT id, email, ext_epoch FROM users WHERE id = ? AND deleted_at IS NULL').bind(claimed.toLowerCase()).first<{ id: string; email: string; ext_epoch: number }>()
    : null;
  const row = found && verifyToken(extScope(found.ext_epoch), bearer) ? { id: found.id, email: found.email } : null;
  if (!row) throw new SaasError(401, 'unauthenticated', 'The extension is signed out. Open CareerAgent to reconnect it.');
  resolved.set(request, row);
  return row;
}

/** onSend: re-sets the cookie when requireUser slid the session's expiry. */
export function applySessionRefresh(request: FastifyRequest, reply: FastifyReply): void {
  const r = refreshed.get(request);
  if (r) setCookie(reply, SESSION_COOKIE, r.token, r.maxAge);
}

export async function getSessionPayload(userId: string): Promise<Session> {
  const account = await accountFor(userId);
  const [u, subscription, usage] = await Promise.all([
    DB.prepare('SELECT id, email, name, avatar_url, email_verified, sign_in_method, created_at FROM users WHERE id = ?')
      .bind(userId)
      .first<any>(),
    getSubscription(userId),
    getUsage(userId, account),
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
    entitlements: entitlementsFor(account.plan, account.included),
    ...(SELFHOST ? { selfhost: true as const, unlimited: true as const } : {}),
  };
}
