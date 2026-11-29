import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import webpush from 'web-push';
import { config } from '../config';
import { pool } from '../db';
import { requireUser, SaasError } from './session';

/**
 * Web push for new matches. The match cron (src/saas/matching.ts) sends each user with push_enabled one
 * notification per run listing the new scores at or above their min_score. A subscription the push service answers
 * 404 or 410 for is gone and is deleted.
 *
 * Env, read at call time: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (a mailto: or https: URL). Without the
 * keys GET /v1/push/key answers { publicKey: null } and nothing is sent.
 */
const vapid = () => {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = process.env;
  return publicKey && privateKey ? { publicKey, privateKey, subject: process.env.VAPID_SUBJECT || 'mailto:support@careeragent.fyi' } : null;
};
const MAX_SUBSCRIPTIONS = 10;
const B64URL = '^[A-Za-z0-9_-]+={0,2}$';

export interface NewMatch { company: string; title: string; score: number }

/** "3 new matches ≥ 75: Razorpay SDE-2 (88), Zeta Backend (81), …" */
export function matchPushText(matches: NewMatch[], minScore: number): string {
  const top = [...matches].sort((a, b) => b.score - a.score);
  const listed = top.slice(0, 3).map((m) => `${m.company} ${m.title} (${m.score})`).join(', ');
  const n = matches.length;
  return `${n} new match${n === 1 ? '' : 'es'} ≥ ${minScore}: ${listed}${n > 3 ? ', …' : ''}`.slice(0, 300);
}

/** Sends one notification to each of the user's subscriptions. Returns how many were delivered. Never throws. */
export async function pushToUser(userId: string, body: string, url: string, log: FastifyBaseLogger): Promise<number> {
  const keys = vapid();
  if (!keys) return 0;
  const { rows } = await pool.query('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1', [userId]);
  const payload = JSON.stringify({ title: 'CareerAgent', body, url });
  let sent = 0;
  await Promise.all(rows.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
        vapidDetails: keys, TTL: 12 * 3600, timeout: 10_000,
      });
      sent++;
      await pool.query('UPDATE push_subscriptions SET last_ok_at = now() WHERE id = $1', [s.id]);
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]).catch(() => {});
      } else {
        log.warn({ status: err?.statusCode, userId }, 'Push not delivered');
      }
    }
  }));
  return sent;
}

export async function pushRoutes(app: FastifyInstance) {
  app.get('/v1/push/key', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=3600');
    return { publicKey: vapid()?.publicKey ?? null };
  });

  app.post('/v1/push/subscribe', {
    bodyLimit: 8 * 1024,
    attachValidation: true,
    schema: {
      body: {
        type: 'object',
        required: ['endpoint', 'keys'],
        properties: {
          endpoint: { type: 'string', minLength: 10, maxLength: 1000, pattern: '^https://' },
          keys: {
            type: 'object',
            required: ['p256dh', 'auth'],
            properties: {
              p256dh: { type: 'string', minLength: 16, maxLength: 200, pattern: B64URL },
              auth: { type: 'string', minLength: 8, maxLength: 100, pattern: B64URL },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    const user = await requireUser(request);
    if (request.validationError) throw new SaasError(400, 'invalid_input', 'That push subscription is not valid.');
    const { endpoint, keys } = request.body as { endpoint: string; keys: { p256dh: string; auth: string } };
    // One browser, one row: re-subscribing (or another account signing in on it) takes the endpoint over.
    const { rows } = await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       SELECT $1, $2, $3, $4 WHERE (SELECT COUNT(*) FROM push_subscriptions WHERE user_id = $1 AND endpoint <> $2) < ${MAX_SUBSCRIPTIONS}
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth
       RETURNING id`,
      [user.id, endpoint, keys.p256dh, keys.auth]
    );
    if (!rows[0]) throw new SaasError(409, 'conflict', `Notifications can be on in at most ${MAX_SUBSCRIPTIONS} browsers. Turn them off in one first.`);
    return reply.status(204).send();
  });

  app.delete('/v1/push/subscribe', async (request, reply) => {
    const user = await requireUser(request);
    const endpoint = (request.body as { endpoint?: unknown } | undefined)?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint) throw new SaasError(400, 'invalid_input', 'Send the subscription endpoint.');
    await pool.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [user.id, endpoint]);
    return reply.status(204).send();
  });
}

export const matchesUrl = () => `${config.webAppUrl}/matches`;
