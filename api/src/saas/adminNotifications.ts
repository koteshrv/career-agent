import type { FastifyInstance } from 'fastify';
import { isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { audit, requireAdmin } from './admin';
import { hrefOk } from './adminOps';
import { config } from '../config';
import { broadcastMailPending, countMailable, kickBroadcastMail, sendBroadcastTest } from './mail';
import { countPushSubscribers, isPushConfigured, pushBroadcast } from './push';
import { KINDS } from './notifications';
import { SaasError } from './session';

/**
 * Admin > Notifications (proxy only, like every /v1/admin route; anyone else gets the guard's 401): POST sends a broadcast to
 * every live account, or only those with a session seen in the last `active_days` days; GET lists broadcasts with delivered /
 * viewed / clicked counts; GET /:id adds who viewed and who clicked, with times. The body is stored once (notifications),
 * the per-user state in user_notifications. Sending is audited. With `email: true` the same message is also mailed (Brevo, via mail.ts) to those
 * recipients who pass OK_USER: the POST answers at once and the mail goes out in the background, a rolling-24 h-capped batch at a time (the
 * minute cron finishes the rest); GET /preview counts the mailable recipients, POST /test-email sends the rendered mail to the admin's own address.
 */
const oneLine = (v: unknown) => sanitizeText(String(v ?? '')).replace(/\s+/g, ' ');
const WHO_MAX = 500;

type Draft = { kind?: string; title: string; body?: string; link?: string | null };
function parseDraft(b: Draft) {
  const title = oneLine(b.title), body = sanitizeText(String(b.body ?? '')).trim();
  if (!title || title.length > 120) throw new SaasError(400, 'invalid_input', 'The title must be 1 to 120 characters.');
  if (body.length > 600) throw new SaasError(400, 'invalid_input', 'The body can be at most 600 characters.');
  const link = oneLine(b.link) || null;
  if (link && !hrefOk(link)) throw new SaasError(400, 'invalid_input', 'The link must be a path like /pricing or an https:// URL.');
  return { title, body, link };
}
/** For broadcasts sent with email: emailed / opened / clicked / failed (from email_log, which Brevo's webhook updates) and how many are still queued. */
async function withEmailStats<T extends { id: string; email: boolean }>(rows: T[]) {
  const ids = rows.filter((r) => r.email).map((r) => r.id);
  if (!ids.length) return rows.map((r) => ({ ...r, email_stats: null }));
  const [stats, pending] = await Promise.all([
    pool.query(
      `SELECT notification_id AS id, count(*) FILTER (WHERE status = 'sent')::int AS emailed, count(opened_at)::int AS opened, count(clicked_at)::int AS clicked,
              count(*) FILTER (WHERE status NOT IN ('sent'))::int AS failed
       FROM email_log WHERE notification_id = ANY($1::uuid[]) GROUP BY 1`, [ids]),
    broadcastMailPending(ids),
  ]);
  const by = new Map(stats.rows.map((r) => [r.id as string, r]));
  return rows.map((r) => ({ ...r, email_stats: r.email ? { emailed: 0, opened: 0, clicked: 0, failed: 0, ...by.get(r.id), pending: pending.get(r.id) ?? 0 } : null }));
}
const needBrevo = () => { if (!config.brevoApiKey) throw new SaasError(409, 'conflict', 'BREVO_API_KEY is not set on the API, so email cannot be sent.'); };

export async function adminNotificationRoutes(app: FastifyInstance) {
  app.get('/v1/admin/notifications/preview', {
    schema: { querystring: { type: 'object', properties: { active_days: { type: 'integer', minimum: 1, maximum: 3650 } } } },
  }, async (request, reply) => {
    await requireAdmin(request);
    const days = (request.query as { active_days?: number }).active_days ?? null;
    reply.header('Cache-Control', 'no-store');
    const [c, pushCount] = await Promise.all([countMailable(days), countPushSubscribers(days)]);
    return { recipients: c.users, email_recipients: c.mailable, email_configured: !!config.brevoApiKey, push_recipients: pushCount, push_configured: isPushConfigured() };
  });

  app.post('/v1/admin/notifications/test-email', {
    schema: {
      body: {
        type: 'object', required: ['title'], additionalProperties: false,
        properties: { title: { type: 'string', maxLength: 300 }, body: { type: 'string', maxLength: 2000 }, link: { type: ['string', 'null'], maxLength: 500 } },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const d = parseDraft(request.body as Draft);
    needBrevo();
    await sendBroadcastTest(admin.email, d);
    return { sent_to: admin.email };
  });

  app.post('/v1/admin/notifications', {
    schema: {
      body: {
        type: 'object', required: ['kind', 'title'], additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: [...KINDS] }, title: { type: 'string', maxLength: 300 }, body: { type: 'string', maxLength: 2000 },
          link: { type: ['string', 'null'], maxLength: 500 }, active_days: { type: ['integer', 'null'], minimum: 1, maximum: 3650 },
          email: { type: 'boolean' }, push: { type: 'boolean' },
        },
      },
    },
  }, async (request) => {
    const admin = await requireAdmin(request);
    const b = request.body as Draft & { kind: string; active_days?: number | null; email?: boolean; push?: boolean };
    const { title, body, link } = parseDraft(b);
    const email = b.email === true;
    const sendPush = b.push !== false && isPushConfigured();
    if (email) needBrevo();
    const days = b.active_days ?? null;
    // ponytail: one INSERT ... SELECT delivers to everyone in a single statement; batch it if the user table outgrows a few hundred thousand rows.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query(
        `INSERT INTO notifications (kind, title, body, link, broadcast, audience, created_by, email) VALUES ($1, $2, $3, $4, TRUE, $5::jsonb, $6, $7) RETURNING id`,
        [b.kind, title, body, link, days ? JSON.stringify({ active_days: days }) : null, admin.email, email]
      );
      const id = rows[0].id as string;
      const sent = await c.query(
        `INSERT INTO user_notifications (notification_id, user_id)
         SELECT $1, u.id FROM users u WHERE u.deleted_at IS NULL
           AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.last_seen_at > now() - make_interval(days => $2)))`,
        [id, days]
      );
      await c.query('COMMIT');
      const queued = email ? (await broadcastMailPending([id])).get(id) ?? 0 : 0;
      await audit(admin, 'notification_broadcast', id, { kind: b.kind, title, link, active_days: days, delivered: sent.rowCount, email, email_queued: queued, push: sendPush });
      if (email) kickBroadcastMail(request.log); // background: the response does not wait for Brevo
      if (sendPush) void pushBroadcast({ id, title, body, url: link, activeDays: days }, request.log);
      return { id, delivered: sent.rowCount ?? 0, email, email_queued: queued, push: sendPush };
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
      `SELECT n.id, n.kind, n.title, n.body, n.link, n.audience, n.created_by, n.created_at, n.email,
              COUNT(u.user_id)::int AS delivered, COUNT(u.viewed_at)::int AS viewed, COUNT(u.clicked_at)::int AS clicked
       FROM (SELECT * FROM notifications WHERE broadcast ORDER BY created_at DESC LIMIT 100) n
       LEFT JOIN user_notifications u ON u.notification_id = n.id
       GROUP BY n.id, n.kind, n.title, n.body, n.link, n.audience, n.created_by, n.created_at, n.email
       ORDER BY n.created_at DESC`
    );
    reply.header('Cache-Control', 'no-store');
    return { broadcasts: await withEmailStats(rows) };
  });

  app.get('/v1/admin/notifications/:id', async (request, reply) => {
    await requireAdmin(request);
    const id = (request.params as { id: string }).id;
    if (!isValidUuid(id)) throw new SaasError(404, 'not_found', 'No such broadcast.');
    const { rows } = await pool.query(
      `SELECT n.id, n.kind, n.title, n.body, n.link, n.audience, n.created_by, n.created_at, n.email,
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
    const mail = (col: 'opened_at' | 'clicked_at') => pool.query(
      `SELECT usr.id AS user_id, usr.email, l.${col} AS at FROM email_log l JOIN users usr ON usr.id = l.user_id
       WHERE l.notification_id = $1 AND l.${col} IS NOT NULL ORDER BY l.${col} DESC LIMIT ${WHO_MAX}`,
      [id]
    );
    const [viewers, clickers, openers, mailClickers] = await Promise.all([who('viewed_at'), who('clicked_at'), ...(rows[0].email ? [mail('opened_at'), mail('clicked_at')] : [])]);
    reply.header('Cache-Control', 'no-store');
    return {
      broadcast: (await withEmailStats(rows))[0], viewers: viewers.rows, clickers: clickers.rows, limit: WHO_MAX,
      email_openers: openers?.rows ?? [], email_clickers: mailClickers?.rows ?? [],
    };
  });
}
