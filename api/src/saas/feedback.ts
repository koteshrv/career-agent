import type { FastifyInstance } from 'fastify';
import { hashClientIp, isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { clientIp, requireUser, SaasError } from './session';

/**
 * POST /v1/feedback: a bug, a bad job, an idea; signed in (ca_session) or anonymous. Stored in app_feedback (0029),
 * 10 per IP hash per hour (FEEDBACK_PER_HOUR). GET /v1/admin/reports: the owner's inbox, app_feedback merged with
 * job_reports (POST /v1/jobs/report), newest first. The owner is whoever signs in with an address in ADMIN_EMAILS
 * (comma list, case-insensitive); anyone else gets 403, and with ADMIN_EMAILS unset nobody is the owner.
 */
const KINDS = ['bug', 'job', 'idea', 'other'];
const MAX_MESSAGE = 4000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const adminEmails = () => (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

export async function feedbackRoutes(app: FastifyInstance) {
  app.post('/v1/feedback', {
    schema: {
      body: {
        type: 'object',
        required: ['kind', 'message'],
        properties: {
          kind: { type: 'string', enum: KINDS },
          message: { type: 'string', minLength: 1, maxLength: MAX_MESSAGE },
          page_url: { type: 'string', maxLength: 2048 },
          job_id: { type: 'string' },
          contact_email: { type: 'string', maxLength: 254 },
        },
      },
    },
  }, async (request, reply) => {
    const b = request.body as { kind: string; message: string; page_url?: string; job_id?: string; contact_email?: string };
    const message = sanitizeText(b.message).trim();
    if (!message) throw new SaasError(400, 'invalid_input', 'Please write a message.');
    if (b.job_id !== undefined && !isValidUuid(b.job_id)) throw new SaasError(400, 'invalid_input', '`job_id` must be a UUID.');
    if (b.contact_email && !EMAIL_RE.test(b.contact_email)) throw new SaasError(400, 'invalid_input', 'Please enter a valid email address.');

    const ipHash = hashClientIp(clientIp(request));
    const max = parseInt(process.env.FEEDBACK_PER_HOUR ?? '', 10) || 10;
    const ok = await checkRateLimit(ipHash, max, 3600, 'feedback').catch(() => true); // fails open, like the rest
    if (!ok) throw new SaasError(429, 'rate_limited', 'Too many reports from your network. Please try again later.', 3600);

    const user = await requireUser(request).catch(() => null);
    const ua = request.headers['user-agent'];
    await pool.query(
      `INSERT INTO app_feedback (user_id, kind, message, page_url, job_id, contact_email, ip_hash, user_agent)
       VALUES ($1, $2, $3, $4, (SELECT id FROM jobs WHERE id = $5::uuid), $6, $7, $8)`,
      [
        user?.id ?? null, b.kind, message, b.page_url ? sanitizeText(b.page_url) : null, b.job_id ?? null,
        b.contact_email ?? null, ipHash, typeof ua === 'string' ? ua.slice(0, 512) : null,
      ]
    );
    return reply.code(201).send({ ok: true });
  });

  app.get('/v1/admin/reports', async (request, reply) => {
    const user = await requireUser(request);
    if (!adminEmails().includes(user.email.toLowerCase())) throw new SaasError(403, 'forbidden', 'This page is for the owner only.');
    const q = request.query as { limit?: string; before?: string };
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 50, 1), 200);
    const before = q.before ? new Date(q.before) : null;
    if (before && Number.isNaN(before.getTime())) throw new SaasError(400, 'invalid_input', '`before` must be an ISO date.');
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT 'feedback' AS source, f.id::text, f.created_at, f.kind AS kind_or_reason, f.message, f.page_url,
                f.job_id, u.email AS user_email
         FROM app_feedback f LEFT JOIN users u ON u.id = f.user_id
         UNION ALL
         SELECT 'job_report', r.job_id::text || ':' || left(r.reporter_ip_hash, 12), r.created_at, r.reason, r.details, NULL,
                r.job_id, NULL
         FROM job_reports r
       ) x
       WHERE ($1::timestamptz IS NULL OR x.created_at < $1)
       ORDER BY x.created_at DESC LIMIT $2`,
      [before, limit]
    );
    const ids = [...new Set(rows.map((r) => r.job_id).filter(Boolean))];
    const { rows: jobs } = ids.length
      ? await pool.query(`SELECT id::text, title, company, COALESCE(apply_url, url) AS url FROM jobs WHERE id = ANY($1::uuid[])`, [ids])
      : { rows: [] };
    const byId = new Map(jobs.map((j) => [j.id, j]));
    reply.header('Cache-Control', 'no-store');
    return {
      items: rows.map(({ job_id, ...r }) => ({ ...r, job: (job_id && byId.get(job_id)) || null })),
    };
  });
}
