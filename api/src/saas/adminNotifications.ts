import type { FastifyInstance } from 'fastify';
import { isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { audit, requireAdmin } from './admin';
import { hrefOk } from './adminOps';
import { KINDS } from './notifications';
import { SaasError } from './session';

/**
 * Admin > Notifications (proxy only, like every /v1/admin route; anyone else gets the guard's 401): POST sends a broadcast to
 * every live account, or only those with a session seen in the last `active_days` days; GET lists broadcasts with delivered /
 * viewed / clicked counts; GET /:id adds who viewed and who clicked, with times. The body is stored once (notifications),
 * the per-user state in user_notifications. Sending is audited.
 */
const oneLine = (v: unknown) => sanitizeText(String(v ?? '')).replace(/\s+/g, ' ');
const WHO_MAX = 500;

export async function adminNotificationRoutes(app: FastifyInstance) {
  app.post('/v1/admin/notifications', {
    schema: {
      body: {
        type: 'object', required: ['kind', 'title'], additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: [...KINDS] }, title: { type: 'string', maxLength: 300 }, body: { type: 'string', maxLength: 2000 },
          link: { type: ['string', 'null'], maxLength: 500 }, active_days: { type: ['integer', 'null'], minimum: 1, maximum: 3650 },
        },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const b = request.body as { kind: string; title: string; body?: string; link?: string | null; active_days?: number | null };
    const title = oneLine(b.title), body = sanitizeText(String(b.body ?? '')).trim();
    if (!title || title.length > 120) throw new SaasError(400, 'invalid_input', 'The title must be 1 to 120 characters.');
    if (body.length > 600) throw new SaasError(400, 'invalid_input', 'The body can be at most 600 characters.');
    const link = oneLine(b.link) || null;
    if (link && !hrefOk(link)) throw new SaasError(400, 'invalid_input', 'The link must be a path like /pricing or an https:// URL.');
    const days = b.active_days ?? null;
    // ponytail: one INSERT ... SELECT delivers to everyone in a single statement; batch it if the user table outgrows a few hundred thousand rows.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query(
        `INSERT INTO notifications (kind, title, body, link, broadcast, audience, created_by) VALUES ($1, $2, $3, $4, TRUE, $5::jsonb, $6) RETURNING id`,
        [b.kind, title, body, link, days ? JSON.stringify({ active_days: days }) : null, admin.email]
      );
      const id = rows[0].id as string;
      const sent = await c.query(
        `INSERT INTO user_notifications (notification_id, user_id)
         SELECT $1, u.id FROM users u WHERE u.deleted_at IS NULL
           AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.last_seen_at > now() - make_interval(days => $2)))`,
        [id, days]
      );
      await c.query('COMMIT');
      await audit(admin, 'notification_broadcast', id, { kind: b.kind, title, link, active_days: days, delivered: sent.rowCount });
      return { id, delivered: sent.rowCount ?? 0 };
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  });

  app.get('/v1/admin/notifications', async (request, reply) => {
    await requireAdmin(request);
    const { rows } = await pool.query(
      `SELECT n.id, n.kind, n.title, n.body, n.link, n.audience, n.created_by, n.created_at,
              COUNT(u.user_id)::int AS delivered, COUNT(u.viewed_at)::int AS viewed, COUNT(u.clicked_at)::int AS clicked
       FROM (SELECT * FROM notifications WHERE broadcast ORDER BY created_at DESC LIMIT 100) n
       LEFT JOIN user_notifications u ON u.notification_id = n.id
       GROUP BY n.id, n.kind, n.title, n.body, n.link, n.audience, n.created_by, n.created_at
       ORDER BY n.created_at DESC`
    );
    reply.header('Cache-Control', 'no-store');
    return { broadcasts: rows };
  });

  app.get('/v1/admin/notifications/:id', async (request, reply) => {
    await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'No such broadcast.');
    const { rows } = await pool.query(
      `SELECT n.id, n.kind, n.title, n.body, n.link, n.audience, n.created_by, n.created_at,
              COUNT(u.user_id)::int AS delivered, COUNT(u.viewed_at)::int AS viewed, COUNT(u.clicked_at)::int AS clicked
       FROM notifications n LEFT JOIN user_notifications u ON u.notification_id = n.id
       WHERE n.id = $1 AND n.broadcast GROUP BY n.id`,
      [id]
    );
    if (!rows[0]) throw new SaasError(404, 'not_found', 'No such broadcast.');
    const who = (col: 'viewed_at' | 'clicked_at') => pool.query(
      `SELECT usr.id AS user_id, usr.email, u.${col} AS at FROM user_notifications u JOIN users usr ON usr.id = u.user_id
       WHERE u.notification_id = $1 AND u.${col} IS NOT NULL ORDER BY u.${col} DESC LIMIT ${WHO_MAX}`,
      [id]
    );
    const [viewers, clickers] = await Promise.all([who('viewed_at'), who('clicked_at')]);
    reply.header('Cache-Control', 'no-store');
    return { broadcast: rows[0], viewers: viewers.rows, clickers: clickers.rows, limit: WHO_MAX };
  });
}
