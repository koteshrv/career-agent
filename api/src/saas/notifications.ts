import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { isValidUuid } from '../app';
import { pool } from '../db';
import { requireUser, SaasError } from './session';

/**
 * In-app notifications (the web bell). A message is stored once in `notifications` (an admin broadcast, or a per-user note
 * such as new matches); `user_notifications` holds each user's delivered / viewed / clicked state (migration 0096). Every
 * route here reads and writes only the signed-in user's own rows. The admin side is adminNotifications.ts.
 */
export const KINDS = ['platform', 'suggestion', 'alert'] as const;
export type NotificationKind = (typeof KINDS)[number];
export const LIST_MAX = 50;

/** Adds a note for one user. Never throws: a notification must not break the job that raises it. */
export async function notifyUser(userId: string, n: { kind: NotificationKind; title: string; body?: string; link?: string | null }, log?: FastifyBaseLogger): Promise<void> {
  try {
    await pool.query(
      `WITH n AS (INSERT INTO notifications (kind, title, body, link) VALUES ($2, $3, $4, $5) RETURNING id)
       INSERT INTO user_notifications (notification_id, user_id) SELECT id, $1 FROM n`,
      [userId, n.kind, n.title.slice(0, 120), (n.body ?? '').slice(0, 600), n.link ?? null]
    );
  } catch (err) {
    log?.warn({ err, userId }, 'Notification not stored');
  }
}

export const MATCH_BELL_COOLDOWN_MS = 2 * 60 * 60 * 1000;

/**
 * Match alert for the in-app bell: never stacks multiple unread match alerts.
 * - If the user still has an unread non-broadcast `alert` notification, updates it in place and bumps `delivered_at`.
 * - Otherwise, if an `alert` notification was already delivered within `cooldownMs`, skips creating a noisy follow-up.
 * - Otherwise inserts a fresh `alert` notification.
 */
export async function notifyMatchAlert(
  userId: string,
  n: { title: string; body?: string; link?: string | null },
  log?: FastifyBaseLogger,
  cooldownMs = MATCH_BELL_COOLDOWN_MS
): Promise<'coalesced' | 'skipped' | 'inserted'> {
  const title = n.title.slice(0, 120);
  const body = (n.body ?? '').slice(0, 600);
  const link = n.link ?? null;
  try {
    const unread = await pool.query<{ notification_id: string }>(
      `SELECT u.notification_id
       FROM user_notifications u
       JOIN notifications n ON n.id = u.notification_id
       WHERE u.user_id = $1 AND u.viewed_at IS NULL AND n.kind = 'alert' AND NOT n.broadcast
       ORDER BY u.delivered_at DESC
       LIMIT 1`,
      [userId]
    );
    if (unread.rows[0]) {
      const nid = unread.rows[0].notification_id;
      await pool.query('UPDATE notifications SET title = $2, body = $3, link = $4 WHERE id = $1', [nid, title, body, link]);
      await pool.query('UPDATE user_notifications SET delivered_at = now() WHERE notification_id = $1 AND user_id = $2', [nid, userId]);
      return 'coalesced';
    }
    if (cooldownMs > 0) {
      const recent = await pool.query<{ delivered_at: Date }>(
        `SELECT u.delivered_at
         FROM user_notifications u
         JOIN notifications n ON n.id = u.notification_id
         WHERE u.user_id = $1 AND n.kind = 'alert' AND NOT n.broadcast
         ORDER BY u.delivered_at DESC
         LIMIT 1`,
        [userId]
      );
      if (recent.rows[0] && Date.now() - new Date(recent.rows[0].delivered_at).getTime() < cooldownMs) {
        return 'skipped';
      }
    }
    await notifyUser(userId, { kind: 'alert', title, body, link }, log);
    return 'inserted';
  } catch (err) {
    log?.warn({ err, userId }, 'Match alert notification not stored');
    return 'skipped';
  }
}

const idOf = (request: { params: unknown }) => {
  const id = (request.params as { id: string }).id;
  if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'No such notification.');
  return id;
};

export async function notificationRoutes(app: FastifyInstance) {
  // Newest first. `before` (an ISO time, the last item's created_at) pages back. `unread` is the full count, not the page's.
  app.get('/v1/notifications', async (request, reply) => {
    const user = await requireUser(request);
    const q = request.query as { limit?: string; before?: string };
    const limit = Math.min(Math.max(Number.parseInt(q.limit ?? '', 10) || 30, 1), LIST_MAX);
    const before = q.before ? new Date(q.before) : null;
    if (before && Number.isNaN(before.getTime())) throw new SaasError(400, 'invalid_input', '`before` must be an ISO date.');
    const [{ rows }, unread] = await Promise.all([
      pool.query(
        `SELECT n.id, n.kind, n.title, n.body, n.link, u.delivered_at AS created_at, u.viewed_at, u.clicked_at
         FROM user_notifications u JOIN notifications n ON n.id = u.notification_id
         WHERE u.user_id = $1 AND ($2::timestamptz IS NULL OR u.delivered_at < $2)
         ORDER BY u.delivered_at DESC, n.id LIMIT $3`,
        [user.id, before, limit]
      ),
      unreadCount(user.id),
    ]);
    reply.header('Cache-Control', 'no-store');
    return { notifications: rows, unread };
  });

  // The bell polls this: one index-only count over the user's unread rows.
  app.get('/v1/notifications/unread-count', async (request, reply) => {
    const user = await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    return { unread: await unreadCount(user.id) };
  });

  app.post('/v1/notifications/read-all', async (request) => {
    const user = await requireUser(request);
    const r = await pool.query('UPDATE user_notifications SET viewed_at = now() WHERE user_id = $1 AND viewed_at IS NULL', [user.id]);
    return { updated: r.rowCount ?? 0, unread: 0 };
  });

  // Both are idempotent and answer 404 for a notification that is not this user's (never another user's state).
  // A click also counts as a view.
  for (const [action, set] of [['viewed', 'viewed_at = COALESCE(viewed_at, now())'], ['clicked', 'viewed_at = COALESCE(viewed_at, now()), clicked_at = COALESCE(clicked_at, now())']] as const) {
    app.post(`/v1/notifications/:id/${action}`, async (request, reply) => {
      const user = await requireUser(request);
      const r = await pool.query(`UPDATE user_notifications SET ${set} WHERE user_id = $1 AND notification_id = $2`, [user.id, idOf(request)]);
      if (!r.rowCount) throw new SaasError(404, 'not_found', 'No such notification.');
      return reply.status(204).send();
    });
  }
}

async function unreadCount(userId: string): Promise<number> {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM user_notifications WHERE user_id = $1 AND viewed_at IS NULL', [userId]);
  return rows[0].n;
}
