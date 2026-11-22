import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { deleteAccount } from './auth';
import { adminEmails, clearSessionCookie, requireUser, SaasError } from './session';
import { getDetails, listAnswers, listDrafts, listPipeline } from './sync';

/**
 * Self-serve account data, for the signed-in user only (the user comes from the session cookie, never from the
 * request: no id or user parameter exists on either route).
 *   DELETE /v1/account         body { confirm: <own email> } -> deleteAccount (src/saas/auth.ts), 204, cookie cleared
 *   GET /v1/account/export     everything stored for the account as a JSON download; the top-level `details`,
 *                              `pipeline`, `scores`, `drafts`, `answers` are exactly what POST /v1/account/import takes
 * Neither accepts the extension bearer: a browser session only.
 */

/** Cookie-authenticated and destructive or bulk: the Origin must be allowlisted even where the global hook would skip it. */
function requireBrowserSession(request: FastifyRequest) {
  const origin = request.headers.origin;
  if (!origin || !config.allowedOrigins.includes(origin)) {
    throw new SaasError(403, 'csrf', 'This request was blocked for your security. Please reload the page and try again.');
  }
  return requireUser(request);
}

async function limit(userId: string, max: number, secs: number, bucket: string) {
  if (!(await checkRateLimit(userId, max, secs, bucket).catch(() => true))) {
    throw new SaasError(429, 'rate_limited', 'Too many attempts. Please try again later.', secs);
  }
}

export async function accountRoutes(app: FastifyInstance) {
  app.delete('/v1/account', {
    schema: { body: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'string', maxLength: 320 } } } },
  }, async (request, reply) => {
    const user = await requireBrowserSession(request);
    await limit(user.id, 5, 3600, 'account-delete'); // counts wrong confirmations too
    if (adminEmails().includes(user.email.toLowerCase())) {
      throw new SaasError(403, 'forbidden', 'An admin account cannot be deleted here.');
    }
    if ((request.body as { confirm: string }).confirm.trim().toLowerCase() !== user.email.toLowerCase()) {
      throw new SaasError(400, 'invalid_input', 'Type your email exactly to confirm.');
    }
    await deleteAccount(user, request.log);
    await pool.query(`INSERT INTO admin_audit (admin_email, action, target) VALUES ('self', 'self_delete_account', $1)`, [user.id]);
    request.log.info({ userId: user.id }, 'Account deleted by its owner');
    clearSessionCookie(request, reply);
    return reply.status(204).send();
  });

  app.get('/v1/account/export', async (request, reply) => {
    const user = await requireBrowserSession(request);
    await limit(user.id, 5, 3600, 'account-export');
    const id = user.id;
    const q = async (sql: string) => (await pool.query(sql, [id])).rows;
    const [account] = await q('SELECT email, name, created_at, email_opt_out_at, referral_code FROM users WHERE id = $1');
    const [profile] = await q('SELECT profile, updated_at FROM user_profiles WHERE user_id = $1');
    const scores = await q(
      `SELECT job_id::text AS id, score, verdict, reason, matches, gaps, scored_at FROM user_job_scores
       WHERE user_id = $1 ORDER BY scored_at DESC LIMIT 5000`
    );
    const [tg] = await q('SELECT username, linked_at FROM telegram_links WHERE user_id = $1');
    const [push] = await q('SELECT COUNT(*)::int AS n FROM push_subscriptions WHERE user_id = $1');
    const [link] = await q(
      `SELECT l.code, (SELECT COUNT(*)::int FROM referral_redemptions r WHERE r.link_id = l.id) AS joined
       FROM referral_links l WHERE l.owner_user_id = $1`
    );
    const [redeemed] = await q('SELECT redeemed_at, reward_status, reward_credits FROM referral_redemptions WHERE user_id = $1');
    const body = {
      version: 1,
      exportedAt: new Date().toISOString(),
      account: { email: account.email, name: account.name, createdAt: account.created_at, emailOptOut: account.email_opt_out_at !== null },
      profile: profile ? { ...profile.profile, updatedAt: profile.updated_at } : null,
      ...((d) => (d ? { details: d } : {}))((await getDetails(id)).details), // omitted when none: the import route rejects null
      pipeline: await listPipeline(id),
      scores: scores.map(({ scored_at, matches, gaps, ...r }) => ({ ...r, matches: matches ?? [], gaps: gaps ?? [], scoredAt: scored_at.toISOString() })),
      drafts: await listDrafts(id),
      answers: await listAnswers(id),
      savedSearches: await q('SELECT name, params, created_at FROM saved_searches WHERE user_id = $1 ORDER BY created_at DESC'),
      follows: await q('SELECT company_name AS company, push, created_at FROM followed_companies WHERE user_id = $1 ORDER BY created_at DESC'),
      searchAlerts: await q('SELECT name, params, push, created_at FROM search_alerts WHERE user_id = $1 ORDER BY created_at DESC'),
      alertSettings: { telegramLinked: Boolean(tg), telegramUsername: tg?.username ?? null, pushDevices: push.n },
      // Metadata only (no storage key or hash); the files themselves download from /v1/resumes and /v1/documents.
      resumes: await q('SELECT id, name, filename, content_type, size, is_primary, text, data, created_at FROM resumes WHERE user_id = $1 ORDER BY created_at DESC'),
      documents: await q('SELECT id, kind, filename, content_type, size, job_id, created_at FROM documents WHERE user_id = $1 ORDER BY created_at DESC'),
      referral: { code: link?.code ?? account.referral_code ?? null, invitedJoined: link?.joined ?? 0, redeemed: redeemed ?? null },
    };
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Disposition', `attachment; filename="careeragent-export-${new Date().toISOString().slice(0, 10)}.json"`);
    return reply.type('application/json; charset=utf-8').send(JSON.stringify(body));
  });
}
