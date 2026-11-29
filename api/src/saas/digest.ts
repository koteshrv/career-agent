import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { pool } from '../db';
import { isValidUuid, secretEquals } from '../app';
import { checkRateLimit } from '../redis';
import { cleanReason } from './ai';
import { accountFor, entitlementsFor } from './credits';
import { sendEmail } from './email';
import { cronAuthorized, minScoreSql, withRunLock } from './matching';
import { recordCron } from '../cronRuns';
import { loadFeatures } from './features';

/**
 * The match digest (Pro only, opt-in): POST /v1/cron/digest, run once a day, emails each Pro user with
 * digest_enabled their unemailed scores >= min_score, once, and marks them emailed. digest_frequency 'daily'
 * gets every run; 'weekly' (the default) only the run on digest_weekday (0 = Sunday, UTC), Monday when unset.
 * Users who were emailed longest ago (or never) go first, so the ones a capped run defers are first in line next
 * time. POST
 * /v1/digest/unsubscribe is the RFC 8058 one-click target its
 * List-Unsubscribe header points at.
 *
 * Env (read here, like src/saas/ai.ts): DIGEST_FROM (default EMAIL_FROM),
 * DIGEST_DAILY_LIMIT (default 50), DIGEST_SECRET
 * (default JWT_SECRET; changing it voids the links in emails already sent).
 */
const digestFrom = () => process.env.DIGEST_FROM || config.emailFrom;
const digestDailyLimit = () => parseInt(process.env.DIGEST_DAILY_LIMIT ?? '', 10) || 50;
const digestSecret = () => process.env.DIGEST_SECRET || config.jwtSecret;
const LISTED = 15; // the default; the owner's digest_max_items (features.ts) overrides it
const DIGEST_LOCK = 727277; // matching.ts holds 727275 and 727276
const MONDAY = 1;

// ---------------------------------------------------------------- unsubscribe token

// No expiry on purpose: an unsubscribe link in a months-old email must still work.
const sign = (userId: string) =>
  createHmac('sha256', digestSecret()).update(`digest-unsubscribe:${userId}`).digest('base64url');

export const unsubscribeToken = (userId: string) => `${userId}.${sign(userId)}`;

/** The user id a token was issued for, or null. */
export function verifyUnsubscribeToken(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const [userId, sig, extra] = token.split('.');
  if (extra !== undefined || !isValidUuid(userId) || !secretEquals(sig, sign(userId))) return null;
  return userId.toLowerCase();
}

export const unsubscribeUrl = (userId: string) =>
  `${config.publicApiUrl}/v1/digest/unsubscribe?token=${encodeURIComponent(unsubscribeToken(userId))}`;

// ---------------------------------------------------------------- digest

export interface DigestRow {
  user_id: string; email: string; job_id: string; company: string; title: string; score: number; reason: string | null; url: string;
}

// cleanReason again: scores stored before it existed may still carry links.
const oneLine = (s: string | null) => {
  const t = cleanReason(s);
  return t.length > 200 ? `${t.slice(0, 199)}…` : t;
};

/** Best score first; `rows` is already in that order. */
export const draftLink = (jobId: string, kind: 'resume' | 'cover_letter') => `${config.webAppUrl}/drafts?job=${encodeURIComponent(jobId)}&kind=${kind}`;

export function digestEmail(rows: DigestRow[], unsubscribe: string, listed = LISTED): { subject: string; text: string } {
  const more = rows.length - listed;
  const jobs = rows.slice(0, listed).map((r) =>
    [`${r.score}/100  ${r.title} at ${r.company}`, ...(r.reason ? [`  ${oneLine(r.reason)}`] : []), `  ${r.url}`,
      `  Tailor your resume: ${draftLink(r.job_id, 'resume')}`, `  Write a cover letter: ${draftLink(r.job_id, 'cover_letter')}`].join('\n'));
  return {
    subject: `${rows.length} new job ${rows.length === 1 ? 'match' : 'matches'} on CareerAgent`,
    text: [
      'New jobs that match your CareerAgent profile:',
      '',
      jobs.join('\n\n'),
      ...(more > 0 ? ['', `+${more} more: ${config.webAppUrl}`] : []),
      '',
      '--',
      `Stop these emails: ${unsubscribe}`,
    ].join('\n'),
  };
}

/**
 * Digests have their own daily cap (DIGEST_DAILY_LIMIT), below the mail
 * provider's quota they share with sign-in codes, so a digest run can never
 * lock people out of email sign-in. Each send also counts on the shared
 * email-send counter (src/saas/auth.ts), so neither can pass the quota.
 */
async function withinEmailBudget(log: FastifyBaseLogger): Promise<boolean> {
  try {
    return (await checkRateLimit('all', digestDailyLimit(), 86400, 'digest-send'))
      && (await checkRateLimit('all', config.emailDailyLimit, 86400, 'email-send'));
  } catch (err) {
    log.warn({ err }, 'Rate limiter unavailable, allowing digest');
    return true;
  }
}

/** `weekday`: today's, 0 = Sunday (UTC); weekly digests whose day it is go out. */
/** One digest run at a time (the cron route and the admin Tasks tab); null when another is running. */
export const runDigestLocked = (log: FastifyBaseLogger) => withRunLock(DIGEST_LOCK, () => recordCron('digest', () => runDigest(log)));

export async function runDigest(log: FastifyBaseLogger, weekday = new Date().getUTCDay()) {
  // The owner's switches (admin > Features): off skips the run; a set weekday sends every weekly digest on that day.
  const features = await loadFeatures();
  if (!features.digest_enabled) return { users: 0, sent: 0, failed: 0, deferred: 0 };
  // Every unemailed score, not just the last day's: a user a capped run deferred keeps their matches. Old ones are
  // bounded by the 90-day prune in the match cron.
  const { rows } = await pool.query<DigestRow>(
    `WITH pending AS (
       SELECT s.user_id, u.email, s.job_id, j.company, j.title, s.score, s.reason, COALESCE(j.apply_url, j.url) AS url, s.scored_at
       FROM user_job_scores s
       JOIN user_profiles p ON p.user_id = s.user_id
       JOIN users u ON u.id = s.user_id
       JOIN jobs j ON j.id = s.job_id
       WHERE s.emailed_at IS NULL AND s.source = 'match'
         AND s.score >= ${minScoreSql('p')}
         AND COALESCE((p.profile->>'digest_enabled')::boolean, false)
         AND (p.profile->>'digest_frequency' = 'daily'
              OR COALESCE($2::int, (p.profile->>'digest_weekday')::int, ${MONDAY}) = $1)
         AND EXISTS (SELECT 1 FROM subscriptions sub WHERE sub.user_id = s.user_id AND sub.status <> 'created')
         AND u.deleted_at IS NULL AND u.email_verified
         AND j.status = 'active' AND j.is_flagged = false
     ), last AS (
       SELECT e.user_id, max(e.emailed_at) AS emailed_at FROM user_job_scores e
       WHERE e.user_id IN (SELECT user_id FROM pending) GROUP BY e.user_id
     )
     SELECT pending.user_id, email, job_id, company, title, score, reason, url
     FROM pending LEFT JOIN last USING (user_id)
     ORDER BY last.emailed_at NULLS FIRST, pending.user_id, score DESC, scored_at DESC`,
    [weekday, features.digest_weekday]
  );
  const byUser = new Map<string, DigestRow[]>();
  for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  // Pro only: the plan rules live in billing, so the SQL above only narrows it to accounts with a subscription.
  for (const userId of [...byUser.keys()]) {
    const account = await accountFor(userId);
    if (!entitlementsFor(account.plan).includes('instant_alerts')) byUser.delete(userId);
  }

  let sent = 0, failed = 0, deferred = 0;
  for (const [userId, list] of byUser) {
    if (!(await withinEmailBudget(log))) {
      deferred = byUser.size - sent - failed;
      log.warn({ deferred }, 'Digest stopped at its share of the daily email quota');
      break;
    }
    const unsubscribe = unsubscribeUrl(userId);
    try {
      await sendEmail({
        from: digestFrom(),
        to: list[0].email,
        ...digestEmail(list, unsubscribe, features.digest_max_items),
        headers: { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      }, log);
    } catch (err) {
      failed++;
      log.warn({ err, userId }, 'Digest email failed');
      continue;
    }
    // After the send: a crash in between re-sends tomorrow's digest rather than losing it.
    await pool.query('UPDATE user_job_scores SET emailed_at = now() WHERE user_id = $1 AND job_id = ANY($2::uuid[])', [
      userId, list.map((r) => r.job_id),
    ]);
    sent++;
    // ponytail: fixed pause for Resend's 2 requests/second; batch sends if digests outgrow it.
    if (config.emailProvider === 'resend') await sleep(500);
  }
  if (byUser.size) log.info({ users: byUser.size, sent, failed, deferred }, 'Digest run finished');
  return { users: byUser.size, sent, failed, deferred };
}

// ---------------------------------------------------------------- routes

const page = (reply: FastifyReply, status: number, body: string) =>
  reply.code(status).type('text/html; charset=utf-8').header('Cache-Control', 'no-store')
    .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>CareerAgent</title>${body}`);

export async function digestRoutes(app: FastifyInstance) {
  // Server-to-server and mail clients: any content-type (RFC 8058 posts a
  // form body), no CSRF check (src/saas/index.ts skips these paths).
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    raw.post('/v1/cron/digest', async (request, reply) => {
      if (!cronAuthorized(request, reply)) return reply;
      const result = await runDigestLocked(request.log);
      if (!result) return reply.code(409).send({ error: 'A digest run is already in progress.', code: 'conflict' });
      return result;
    });

    // GET is what a click on the link in the email does: it only shows a
    // button, since link scanners follow every GET (RFC 8058 section 3).
    raw.get('/v1/digest/unsubscribe', async (request: FastifyRequest, reply) => {
      if (!verifyUnsubscribeToken((request.query as any)?.token)) return page(reply, 404, '<p>This link is not valid.</p>');
      return page(reply, 200, '<form method="post"><p>Stop the job-match emails?</p><button type="submit">Unsubscribe</button></form>');
    });

    raw.post('/v1/digest/unsubscribe', async (request, reply) => {
      const userId = verifyUnsubscribeToken((request.query as any)?.token);
      if (!userId) return page(reply, 404, '<p>This link is not valid.</p>');
      await pool.query(
        `UPDATE user_profiles SET profile = jsonb_set(profile, '{digest_enabled}', 'false'), updated_at = now() WHERE user_id = $1`,
        [userId]
      );
      return page(reply, 200, '<p>Done. You will not get job-match emails any more. Turn them back on in your CareerAgent settings.</p>');
    });
  });
}
