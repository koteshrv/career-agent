import { emit } from '../events';
import { cleanAttribution, parseAttrParam, type Attribution } from './attribution';
import crypto from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { DB, pool } from '../db';
import { checkRateLimit, incrementCounter, redis } from '../redis';
import { ipKey, isPrivateIp, getTrustedClientIp } from '../app';
import { cancelAllForUser } from './billing';
import { maskEmail, sendSignInCode } from './email';
import { cronAuthorized } from './matching';
import { recordCron } from '../cronRuns';
import { deleteUserFiles, encrypt } from './storage';
import {
  EXT_TOKEN_PREFIX,
  SaasError,
  clearSessionCookie,
  createSession,
  endSession,
  extensionBearer,
  getSessionPayload,
  mintExtensionToken,
  randomToken,
  readCookie,
  requireUser,
  requireUserOrExtension,
  setCookie,
  sha256,
} from './session';
import { warmCandidates } from './matching';

const CODE_TTL = '10 minutes';
const MAX_CODE_ATTEMPTS = 5;
const OAUTH_TTL_SECS = 600;
const OAUTH_COOKIE = 'ca_oauth';
const OAUTH_COOKIE_PATH = '/v1/auth/oauth';
const INVALID_CODE = 'That code is not right or has expired.';
// Wrong codes per address per day, across all its codes: ten codes a day at five tries each would be fifty guesses.
const MAX_FAILED_VERIFIES_PER_DAY = 15;

function parseEmail(body: unknown): string {
  const raw = (body as any)?.email;
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new SaasError(400, 'invalid_input', 'Please enter a valid email address.');
  }
  return email;
}

// An HMAC rather than a bare sha256: a leaked table cannot be reversed by
// hashing all one million codes.
const hashCode = (email: string, code: string) =>
  crypto.createHmac('sha256', config.ipSalt).update(`${email}:${code}`).digest('hex');

/** Throws 429 once `key` passes `max` in the window. Fails open if Redis is down, like the rest of the API. */
async function limit(request: FastifyRequest, key: string, max: number, windowSecs: number, bucket: string, message: string) {
  let ok = true;
  try {
    ok = await checkRateLimit(key, max, windowSecs, bucket);
  } catch (err) {
    request.log.warn({ err, bucket }, 'Rate limiter unavailable, allowing request');
  }
  if (!ok) throw new SaasError(429, 'rate_limited', message, windowSecs);
}

/** IPv4 /24 or IPv6 /56; undefined when there is no trusted public client IP (local dev, tests). */
export function ipPrefix(request: FastifyRequest): string | undefined {
  const ip = getTrustedClientIp(request);
  if (!ip || isPrivateIp(ip)) return undefined;
  const k = ipKey(ip);
  if (k.endsWith('::/64')) {
    const g = k.slice(0, -5).split(':');
    return `${g[0]}:${g[1]}:${g[2]}:${g[3].padStart(4, '0').slice(0, 2)}::/56`;
  }
  return k.split('.').slice(0, 3).join('.') + '.0/24';
}

async function upsertUser(
  email: string,
  method: 'email' | 'google' | 'github',
  profile: { name?: string | null; avatarUrl?: string | null } = {},
  req?: FastifyRequest,
  attr?: Attribution
): Promise<string> {
  // The first-touch columns are set on insert only: a returning user's conflict branch leaves them alone.
  const row = await DB.prepare(
    `INSERT INTO users (email, name, avatar_url, email_verified, sign_in_method, signup_source, signup_medium, signup_campaign, signup_landing)
     VALUES (?, ?, ?, TRUE, ?, ?, ?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET email_verified = TRUE, sign_in_method = EXCLUDED.sign_in_method,
       name = COALESCE(users.name, EXCLUDED.name), avatar_url = COALESCE(users.avatar_url, EXCLUDED.avatar_url)
     RETURNING id, (xmax = 0) AS inserted`
  ).bind(email, profile.name ?? null, profile.avatarUrl ?? null, method, attr?.source ?? null, attr?.medium ?? null, attr?.campaign ?? null, attr?.landing ?? null)
    .first<{ id: string; inserted: boolean }>();
  if (row!.inserted) {
    emit({ name: 'signup', userId: row!.id, props: { method }, req, visitorId: attr?.visitorId });
  }
  return row!.id;
}

// ---- OAuth ----

type OAuthProfile = { subject: string; email: string | null; name: string | null; avatarUrl: string | null };
type Provider = {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  clientId: () => string;
  clientSecret: () => string;
  profile: (accessToken: string) => Promise<OAuthProfile>;
};

async function getJson(url: string, accessToken: string): Promise<any> {
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json', 'user-agent': 'CareerAgent' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${url} responded ${res.status}`);
  return res.json();
}

const PROVIDERS: Record<'google' | 'github', Provider> = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    clientId: () => config.googleClientId,
    clientSecret: () => config.googleClientSecret,
    async profile(token) {
      const u = await getJson('https://openidconnect.googleapis.com/v1/userinfo', token);
      return {
        subject: String(u.sub),
        email: u.email_verified === true && typeof u.email === 'string' ? u.email : null,
        name: u.name ?? null,
        avatarUrl: u.picture ?? null,
      };
    },
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    clientId: () => config.githubClientId,
    clientSecret: () => config.githubClientSecret,
    async profile(token) {
      const [u, emails] = await Promise.all([
        getJson('https://api.github.com/user', token),
        getJson('https://api.github.com/user/emails', token),
      ]);
      const primary = Array.isArray(emails) ? emails.find((e: any) => e.primary && e.verified) : undefined;
      return {
        subject: String(u.id),
        email: primary?.email ?? null,
        name: u.name || u.login || null,
        avatarUrl: u.avatar_url ?? null,
      };
    },
  },
};

const callbackUrl = (provider: string) => `${config.publicApiUrl}/v1/auth/oauth/${provider}/callback`;

/** return_to must be <allowed origin>/auth/callback; anything else gets the default (no open redirect). */
export function safeReturnTo(value: unknown): string {
  const fallback = `${config.webAppUrl}/auth/callback`;
  if (typeof value !== 'string') return fallback;
  try {
    const url = new URL(value);
    return config.allowedOrigins.includes(url.origin) && url.pathname === '/auth/callback' ? url.toString() : fallback;
  } catch {
    return fallback;
  }
}

function redirectWithError(reply: FastifyReply, returnTo: string, code: string, description: string) {
  const url = new URL(returnTo);
  url.searchParams.set('error', code);
  url.searchParams.set('error_description', description);
  return reply.redirect(url.toString());
}

function providerFrom(request: FastifyRequest): Provider & { id: 'google' | 'github' } {
  const id = (request.params as any).provider;
  if (id !== 'google' && id !== 'github') throw new SaasError(404, 'not_found', 'Not found.');
  return { ...PROVIDERS[id as 'google' | 'github'], id };
}

/** Finds the user for a provider identity: the identity itself, else a verified-email match, else a new user. */
async function linkIdentity(provider: 'google' | 'github', p: OAuthProfile & { email: string }, req?: FastifyRequest, attr?: Attribution): Promise<string> {
  const linked = await DB.prepare(
    `SELECT i.user_id FROM user_identities i JOIN users u ON u.id = i.user_id
     WHERE i.provider = ? AND i.provider_user_id = ? AND u.deleted_at IS NULL`
  ).bind(provider, p.subject).first<{ user_id: string }>();
  if (linked) return linked.user_id;
  const userId = await upsertUser(p.email.toLowerCase(), provider, p, req, attr);
  await DB.prepare(
    `INSERT INTO user_identities (provider, provider_user_id, user_id) VALUES (?, ?, ?)
     ON CONFLICT (provider, provider_user_id) DO UPDATE SET user_id = EXCLUDED.user_id`
  ).bind(provider, p.subject, userId).run();
  return userId;
}

export async function authRoutes(app: FastifyInstance) {
  app.get('/v1/auth/session', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    // Signed out is an answer, not an error: a 401 here logged a console error on every page load for visitors.
    const user = await requireUser(request).catch((err) => {
      if (err instanceof SaasError && err.statusCode === 401) return null;
      throw err;
    });
    if (user) warmCandidates(user.id, request.log); // every signed-in page load asks this first: For you is ready when they open it
    return user ? getSessionPayload(user.id) : { user: null };
  });

  app.post('/v1/auth/email/start', async (request) => {
    const email = parseEmail(request.body);
    const prefix = ipPrefix(request);
    const tooMany = 'Too many sign-in emails. Please wait a little and try again.';
    if (prefix) {
      // A Turnstile-backed reader JWT (POST /v1/auth/session) in Authorization
      // earns twenty sends an hour per network; without one, five. ponytail:
      // the web does not send it here yet; require it outright once it does
      // (cheap IPv6 ranges beat any per-prefix limit).
      const human = await request.jwtVerify<{ human?: boolean }>().then((p) => p.human === true, () => false);
      await limit(request, prefix, human ? 20 : 5, 3600, 'email-start-ip', tooMany);
      // The global budget below is the mail provider's quota, not a defence:
      // without this, a handful of subnets can spend the whole day's sends and
      // lock everyone else out of email sign-in. No subnet gets more than a
      // twentieth of it.
      await limit(request, prefix, Math.max(3, Math.ceil(config.emailDailyLimit / 20)), 86400, 'email-start-ip-1d', tooMany);
    }
    const key = sha256(email);
    await limit(request, key, 1, 60, 'email-start-1m', 'We just sent a code. Please wait a minute before asking for another.');
    await limit(request, key, 5, 3600, 'email-start-1h', tooMany);
    await limit(request, key, 10, 86400, 'email-start-1d', tooMany);
    await limit(request, 'all', config.emailDailyLimit, 86400, 'email-send', 'Email sign-in is busy right now. Please try again later or sign in with Google or GitHub.');

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await DB.prepare(`DELETE FROM email_codes WHERE created_at < NOW() - INTERVAL '24 hours'`).run();
    await DB.prepare(
      `INSERT INTO email_codes (email, code_hash, expires_at) VALUES (?, ?, NOW() + INTERVAL '${CODE_TTL}')
       ON CONFLICT (email) DO UPDATE SET code_hash = EXCLUDED.code_hash, attempts = 0,
         expires_at = EXCLUDED.expires_at, created_at = NOW()`
    ).bind(email, hashCode(email, code)).run();
    try {
      await sendSignInCode(email, code, request.log);
    } catch (err) {
      request.log.error({ err, to: maskEmail(email) }, 'Sign-in email failed');
      throw new SaasError(502, 'upstream', 'We could not send the email just now. Please try again in a minute.');
    }
    return { sent: true };
  });

  app.post('/v1/auth/email/verify', async (request, reply) => {
    const email = parseEmail(request.body);
    const code = (request.body as any)?.code;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) throw new SaasError(400, 'invalid_code', INVALID_CODE);
    const prefix = ipPrefix(request);
    if (prefix) await limit(request, prefix, 30, 3600, 'email-verify-ip', 'Too many attempts. Please try again later.');
    const failKey = sha256(email);
    const failedToday = await redis.get(`ratelimit:email-verify-fail:${failKey}`).then(Number, () => 0); // fails open
    if (failedToday >= MAX_FAILED_VERIFIES_PER_DAY) {
      throw new SaasError(429, 'rate_limited', 'Too many wrong codes for this address today. Please try again tomorrow or sign in with Google or GitHub.', 3600);
    }

    // Counting the attempt before comparing keeps parallel guesses within the budget.
    const row = await DB.prepare(
      `UPDATE email_codes SET attempts = attempts + 1
       WHERE email = ? AND attempts < ${MAX_CODE_ATTEMPTS} AND expires_at > NOW()
       RETURNING code_hash, attempts`
    ).bind(email).first<{ code_hash: string; attempts: number }>();
    if (!row) throw new SaasError(400, 'invalid_code', `${INVALID_CODE} Please request a new code.`);
    const given = Buffer.from(hashCode(email, code.trim()));
    if (!crypto.timingSafeEqual(given, Buffer.from(row.code_hash))) {
      await incrementCounter(failKey, 86400, 'email-verify-fail').catch(() => {});
      if (row.attempts >= MAX_CODE_ATTEMPTS) {
        await DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
        throw new SaasError(400, 'invalid_code', 'Too many wrong tries. Please request a new code.');
      }
      throw new SaasError(400, 'invalid_code', INVALID_CODE);
    }
    // Single use: of two racing correct verifies, only one deletes the row.
    const used = await DB.prepare('DELETE FROM email_codes WHERE email = ? AND code_hash = ?').bind(email, row.code_hash).run();
    if (used.meta.changes !== 1) throw new SaasError(400, 'invalid_code', INVALID_CODE);

    const userId = await upsertUser(email, 'email', {}, request, cleanAttribution((request.body as any)?.attribution));
    await createSession(request, reply, userId);
    return getSessionPayload(userId);
  });

  app.get('/v1/auth/oauth/:provider', async (request, reply) => {
    const provider = providerFrom(request);
    const returnTo = safeReturnTo((request.query as any)?.return_to);
    if (!provider.clientId()) {
      return redirectWithError(reply, returnTo, 'provider_unavailable', 'This sign-in option is not available right now.');
    }
    const state = randomToken();
    const verifier = randomToken();
    try {
      await redis.set(`oauth:${state}`, JSON.stringify({ provider: provider.id, verifier, returnTo, attr: parseAttrParam((request.query as any)?.attr) }), 'EX', OAUTH_TTL_SECS);
    } catch (err) {
      request.log.error({ err }, 'OAuth state store unavailable');
      return redirectWithError(reply, returnTo, 'server_error', 'Sign-in is unavailable right now. Please try again.');
    }
    const url = new URL(provider.authorizeUrl);
    url.search = new URLSearchParams({
      client_id: provider.clientId(),
      redirect_uri: callbackUrl(provider.id),
      response_type: 'code',
      scope: provider.scope,
      state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    // Binds the flow to this browser: a callback carrying someone else's state is refused.
    setCookie(reply, OAUTH_COOKIE, state, OAUTH_TTL_SECS, OAUTH_COOKIE_PATH);
    return reply.redirect(url.toString());
  });

  app.get('/v1/auth/oauth/:provider/callback', async (request, reply) => {
    const provider = providerFrom(request);
    const q = (request.query || {}) as Record<string, unknown>;
    const cookieState = readCookie(request, OAUTH_COOKIE);
    setCookie(reply, OAUTH_COOKIE, '', 0, OAUTH_COOKIE_PATH);

    const state = typeof q.state === 'string' ? q.state : '';
    let stored: { provider: string; verifier: string; returnTo: string; attr?: Attribution } | null = null;
    if (state && state === cookieState) {
      try {
        const raw = await redis.getdel(`oauth:${state}`);
        stored = raw ? JSON.parse(raw) : null;
      } catch (err) {
        request.log.error({ err }, 'OAuth state store unavailable');
      }
    }
    if (!stored || stored.provider !== provider.id) {
      return redirectWithError(reply, safeReturnTo(undefined), 'state_mismatch', 'Your sign-in session expired. Please try again.');
    }
    const { returnTo, verifier } = stored;
    if (typeof q.error === 'string' || typeof q.code !== 'string') {
      return q.error === 'access_denied'
        ? redirectWithError(reply, returnTo, 'access_denied', 'Sign-in was cancelled.')
        : redirectWithError(reply, returnTo, 'provider_error', 'The sign-in provider returned an error. Please try again.');
    }

    let profile: OAuthProfile;
    try {
      const res = await fetch(provider.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: q.code,
          redirect_uri: callbackUrl(provider.id),
          client_id: provider.clientId(),
          client_secret: provider.clientSecret(),
          code_verifier: verifier,
        }).toString(),
      });
      const token = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || typeof token.access_token !== 'string') throw new Error(`token exchange failed (${res.status})`);
      // The access token is used for the profile fetch only and never stored.
      profile = await provider.profile(token.access_token);
    } catch (err) {
      request.log.warn({ err, provider: provider.id }, 'OAuth exchange failed');
      return redirectWithError(reply, returnTo, 'provider_error', 'The sign-in provider returned an error. Please try again.');
    }
    if (!profile.email) {
      return redirectWithError(reply, returnTo, 'unverified_email', 'Your account has no verified email address. Verify one with the provider, or sign in with an email code.');
    }

    const userId = await linkIdentity(provider.id, { ...profile, email: profile.email }, request, stored.attr);
    await createSession(request, reply, userId);
    return reply.redirect(returnTo);
  });

  // The extension's bearer token (see requireUserOrExtension): the web app asks for one and passes it over the bridge.
  app.post('/v1/auth/extension-token', async (request, reply) => {
    const user = await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const { token, expiresAt } = await mintExtensionToken(user.id);
    return { token: EXT_TOKEN_PREFIX + token, expiresAt };
  });

  // The extension keeps itself signed in: a token that is still valid buys a fresh one, so it never has to wait for the
  // dashboard to be opened. An expired token (or a deleted account) gets 401 and the dashboard reconnects it.
  app.post('/v1/auth/extension-token/refresh', async (request, reply) => {
    if (extensionBearer(request) === undefined) throw new SaasError(401, 'unauthenticated', 'Send the extension token.');
    const user = await requireUserOrExtension(request);
    reply.header('Cache-Control', 'no-store');
    const { token, expiresAt } = await mintExtensionToken(user.id);
    return { token: EXT_TOKEN_PREFIX + token, expiresAt, email: user.email };
  });

  app.post('/v1/auth/signout', async (request, reply) => {
    await endSession(request, reply);
    return reply.status(204).send();
  });

  // Cron, not a browser: any content-type, no CSRF check (src/saas/index.ts).
  app.register(async (cron) => {
    cron.removeAllContentTypeParsers();
    cron.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    cron.post('/v1/cron/purge-deleted', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      return recordCron('purge-deleted', () => purgeDeletedAccounts(request.log));
    });
  });
}

export const DELETED_KEEP_DAYS = 90;

/**
 * Hard-deletes every account deleted more than DELETED_KEEP_DAYS ago: stored files first, then the user row, and
 * ON DELETE CASCADE takes identities, profile, pipeline, scores, drafts, answers, credits and referrals with it;
 * invoices and subscriptions detach (ON DELETE SET NULL).
 */
export async function purgeDeletedAccounts(log: FastifyBaseLogger): Promise<{ purged: number }> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE deleted_at < NOW() - make_interval(days => $1)`, [DELETED_KEEP_DAYS]
  );
  for (const { id } of rows) {
    await deleteUserFiles(id, log);
    await pool.query('DELETE FROM users WHERE id = $1', [id]);
  }
  if (rows.length) log.info({ purged: rows.length }, 'Deleted accounts purged');
  return { purged: rows.length };
}

/**
 * Deletes an account (the admin area's delete): cancels its subscriptions, ends its access now,
 * and moves the row to the grace period that purgeDeletedAccounts finishes.
 */
export async function deleteAccount(user: { id: string; email: string }, log: FastifyBaseLogger): Promise<void> {
  try {
    await cancelAllForUser(user.id);
  } catch (err) {
    // The deletion is honoured regardless: a provider outage must not make
    // erasure impossible. The subscription row stays live on a deleted
    // user, which is reconcileSubscriptions()' cue to cancel it at the
    // provider on its next run (cron: POST /v1/billing/reconcile).
    log.error({ err, userId: user.id }, 'Account deleted before its subscription could be cancelled');
  }
  // Access ends now: sessions go, and node and extension tokens, the OAuth identity, the crons and every signed-in
  // route check deleted_at. The rows stay DELETED_KEEP_DAYS for fraud and billing checks, then purgeDeletedAccounts
  // erases them. The email moves to an encrypted column so the address can open a brand-new account.
  await DB.batch([
    DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(user.email),
    DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    DB.prepare('DELETE FROM telegram_links WHERE user_id = ?').bind(user.id),
    DB.prepare('DELETE FROM user_page_scores WHERE user_id = ?').bind(user.id),
    DB.prepare(
      `UPDATE users SET deleted_at = NOW(), email = 'deleted+' || id || '@invalid', deleted_email = ?
       WHERE id = ? AND deleted_at IS NULL`
    ).bind(encrypt(Buffer.from(user.email), `users:${user.id}:email`), user.id),
  ]);
}
