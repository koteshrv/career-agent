import type { FastifyInstance } from 'fastify';
import { hashClientIp, isValidUuid, sanitizeText } from '../app';
import { pool } from '../db';
import { checkRateLimit } from '../redis';
import { clientIp, requireUser, SaasError } from './session';

/**
 * POST /v1/feedback: a bug, a bad job, an idea; signed in only (ca_session, so every report has an account and an email;
 * 401 otherwise). Stored in app_feedback (0029),
 * 10 per IP hash per hour (FEEDBACK_PER_HOUR). The owner's inbox (app_feedback merged with job_reports, triage) is in
 * adminOps.ts, /v1/admin/reports*.
 */
const KINDS = ['bug', 'job', 'idea', 'other'];
const MAX_MESSAGE = 4000;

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
        },
      },
    },
  }, async (request, reply) => {
    const b = request.body as { kind: string; message: string; page_url?: string; job_id?: string };
    const message = sanitizeText(b.message).trim();
    if (!message) throw new SaasError(400, 'invalid_input', 'Please write a message.');
    if (b.job_id !== undefined && !isValidUuid(b.job_id)) throw new SaasError(400, 'invalid_input', '`job_id` must be a UUID.');

    const user = await requireUser(request); // 401 when signed out: the report needs an account to answer to
    const ipHash = hashClientIp(clientIp(request));
    const max = parseInt(process.env.FEEDBACK_PER_HOUR ?? '', 10) || 10;
    const ok = await checkRateLimit(ipHash, max, 3600, 'feedback').catch(() => true); // fails open, like the rest
    if (!ok) throw new SaasError(429, 'rate_limited', 'Too many reports from your network. Please try again later.', 3600);

    const ua = request.headers['user-agent'];
    await pool.query(
      `INSERT INTO app_feedback (user_id, kind, message, page_url, job_id, ip_hash, user_agent)
       VALUES ($1, $2, $3, $4, (SELECT id FROM jobs WHERE id = $5::uuid), $6, $7)`,
      [
        user.id, b.kind, message, b.page_url ? sanitizeText(b.page_url) : null, b.job_id ?? null,
        ipHash, typeof ua === 'string' ? ua.slice(0, 512) : null,
      ]
    );
    return reply.code(201).send({ ok: true });
  });
}
