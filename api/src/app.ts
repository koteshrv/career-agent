import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import Fastify, { FastifyRequest, FastifyReply, FastifyError } from 'fastify';
import { DB } from "./db";
import { checkRateLimit } from "./redis";
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';

const TRUSTED_IP_HEADER = (process.env.TRUSTED_IP_HEADER || '').toLowerCase();

function getTrustedClientIp(request: { headers: Record<string, string | string[] | undefined> }): string | undefined {
  if (!TRUSTED_IP_HEADER) return undefined;
  const value = request.headers[TRUSTED_IP_HEADER];
  return typeof value === 'string' ? value : undefined;
}

const app = Fastify({
  logger: {
    serializers: {
      req(req) {
        return {
          method: req.method,
          url: req.url,
          host: req.headers.host,
          remoteAddress: getTrustedClientIp(req) || req.socket?.remoteAddress,
          remotePort: req.socket?.remotePort,
        };
      },
    },
  },
  trustProxy: false,
  bodyLimit: 5 * 1024 * 1024,
  genReqId: () => crypto.randomUUID(),
});

app.register(cors, {
  origin: (origin, cb) => {
    const allowed = (process.env.ALLOWED_ORIGIN || 'http://localhost:5173')
      .split(',')
      .map((o: string) => o.trim());
    if (!origin || allowed.includes(origin)) { cb(null, true); } else { cb(null, false); }
  },
  allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key'],
  methods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
  maxAge: 600,
});

app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
});

app.addHook('onRequest', async (request, reply) => {
  const ip = getTrustedClientIp(request);
  if (ip) {
    const isAllowed = await checkRateLimit(ip, 100, 60);
    if (!isAllowed) {
      return reply.status(429).send({ error: 'Too Many Requests' });
    }
  }
});

const adminSecretMiddleware = async (request: FastifyRequest, reply: FastifyReply) => {
  const adminKey = request.headers['x-admin-key'];
  if (!adminKey || adminKey !== process.env.ADMIN_SECRET) {
    return reply.status(404).send({ error: 'Not found' });
  }
};

const REPORTS_TO_FLAG_JOB = 3;
const MAX_FIELD_LENGTH = 512;
const MAX_URL_LENGTH = 2048;
const PULL_MAX_JOB_AGE_DAYS = 60;

const isValidJobUrl = (value: string): boolean => {
  if (value.length > MAX_URL_LENGTH) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const domain = parsed.hostname.toLowerCase();
  return domain.endsWith('myworkdayjobs.com') ||
         domain.endsWith('greenhouse.io') ||
         domain.endsWith('lever.co') ||
         domain.endsWith('ashbyhq.com');
};

app.post('/v1/jobs/push', async (request, reply) => {
  const jobs = (request.body as any)?.jobs;
  if (!jobs || !Array.isArray(jobs)) {
    return reply.status(400).send({ error: 'Invalid payload, expected array of jobs' });
  }
  if (jobs.length > 1000) {
    return reply.status(413).send({ error: 'Payload too large. Maximum 1000 jobs allowed per request.' });
  }

  const uploaderIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';

  const isValidField = (v: unknown): v is string =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_FIELD_LENGTH;

  const validJobs = jobs.filter(
    (job) =>
      job &&
      typeof job === 'object' &&
      isValidField(job.company) &&
      isValidField(job.title) &&
      typeof job.url === 'string' &&
      isValidJobUrl(job.url.trim()) &&
      (job.location === undefined ||
        job.location === null ||
        (typeof job.location === 'string' && job.location.length <= MAX_FIELD_LENGTH))
  );

  const invalidSkipped = jobs.length - validJobs.length;
  if (invalidSkipped > 0 && validJobs.length === 0) {
      return reply.status(400).send({ error: 'No valid jobs provided. Ensure URLs are from supported ATS domains.' });
  }

  let creditsEarned = 0;
  let failed = 0;

  const stmts = [];
  const insertJobStmt = DB.prepare(
    'INSERT INTO jobs (id, company, title, location, url, uploader_ip) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
  );

  for (const job of validJobs) {
    const jobId = crypto.randomUUID();
    stmts.push(
      insertJobStmt.bind(jobId, job.company, job.title, job.location ?? null, job.url, uploaderIp)
    );
  }

  if (stmts.length > 0) {
    const CHUNK_SIZE = 100;
    for (let i = 0; i < stmts.length; i += CHUNK_SIZE) {
      const chunk = stmts.slice(i, i + CHUNK_SIZE);
      try {
        const results = await DB.batch(chunk);
        for (const result of results) {
          if (result.meta.changes > 0) {
            creditsEarned++;
          }
        }
      } catch (err) {
        failed += chunk.length;
      }
    }
  }

  return reply.send({
    success: true,
    message: `Pushed ${jobs.length} jobs.`,
    jobs_accepted: creditsEarned,
    invalid_skipped: invalidSkipped,
    failed
  });
});

app.get('/v1/jobs/pull', async (request, reply) => {
  const limitParam = parseInt((request.query as any).limit || '10', 10);
  if (!Number.isFinite(limitParam)) {
    return reply.status(400).send({ error: 'Invalid limit parameter' });
  }
  const limit = Math.min(Math.max(limitParam, 1), 100);
  const includeStale = (request.query as any).include_stale === 'true';
  const requesterIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';

  const candidates = await DB.prepare(
    `SELECT id, company, title, location, url, created_at FROM jobs
     WHERE is_flagged = false
       AND id NOT IN (SELECT job_id FROM job_reports WHERE reporter_ip = ?)
       AND (? OR created_at >= NOW() - (INTERVAL '1 day' * ?))
     ORDER BY RANDOM() LIMIT ?`
  )
    .bind(requesterIp, includeStale, PULL_MAX_JOB_AGE_DAYS, limit + 1)
    .all();

  const hasMore = candidates.results.length > limit;
  const toReturn = candidates.results.slice(0, limit);

  return reply.send({
    success: true,
    jobs: toReturn,
    has_more: hasMore,
  });
});

app.post('/v1/jobs/report', async (request, reply) => {
  const body = request.body as any;
  const job_id = body?.job_id;
  const reason = body?.reason;
  const reporterIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';

  if (typeof job_id !== 'string' || job_id.length === 0) {
    return reply.status(400).send({ error: 'Missing or invalid job_id' });
  }
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    return reply.status(400).send({ error: 'Invalid reason' });
  }

  const job = await DB.prepare('SELECT id, is_flagged FROM jobs WHERE id = ?')
    .bind(job_id)
    .first<{ id: string; is_flagged: boolean }>();

  if (!job) {
    return reply.status(404).send({ error: 'Job not found' });
  }

  const insert = await DB.prepare(
    'INSERT INTO job_reports (job_id, reporter_ip, reason) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
  )
    .bind(job_id, reporterIp, typeof reason === 'string' ? reason.slice(0, MAX_FIELD_LENGTH) : null)
    .run();

  if (insert.meta.changes === 0) {
    return reply.send({ success: true, message: 'You have already reported this job.' });
  }

  const countRow = await DB.prepare(
    'SELECT COUNT(DISTINCT reporter_ip)::int AS report_count FROM job_reports WHERE job_id = ?'
  )
    .bind(job_id)
    .first<{ report_count: number }>();

  const reportCount = countRow?.report_count ?? 0;
  let jobFlagged = false;

  if (reportCount >= REPORTS_TO_FLAG_JOB && job.is_flagged === false) {
    const flagResult = await DB.prepare(
      'UPDATE jobs SET is_flagged = true WHERE id = ? AND is_flagged = false'
    )
      .bind(job_id)
      .run();

    if (flagResult.meta.changes > 0) {
      jobFlagged = true;
    }
  }

  return reply.send({
    success: true,
    report_count: reportCount,
    reports_needed_to_flag: REPORTS_TO_FLAG_JOB,
    job_flagged: jobFlagged,
  });
});

async function logAdminAction(
  adminIp: string,
  action: string,
  targetType: 'job',
  targetId: string,
  details?: string
): Promise<void> {
  await DB.prepare(
    'INSERT INTO admin_actions (id, admin_ip, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?, ?)'
  )
    .bind(crypto.randomUUID(), adminIp, action, targetType, targetId, details ?? null)
    .run();
}

app.get(
  '/v1/admin/jobs/flagged',
  { preHandler: [adminSecretMiddleware] },
  async (request, reply) => {
    const limitParam = parseInt((request.query as any)?.limit || '50', 10);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 200) : 50;
    const jobs = await DB.prepare(
      `SELECT id, company, title, location, url, uploader_ip, created_at
       FROM jobs WHERE is_flagged = true ORDER BY created_at DESC LIMIT ?`
    )
      .bind(limit)
      .all();
    return reply.send({ jobs: jobs.results });
  }
);

app.post(
  '/v1/admin/jobs/:id/unflag',
  { preHandler: [adminSecretMiddleware] },
  async (request, reply) => {
    const { id } = request.params as { id: string };
    const adminIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';
    const result = await DB.prepare('UPDATE jobs SET is_flagged = false WHERE id = ?')
      .bind(id)
      .run();
    if (result.meta.changes === 0) {
      return reply.status(404).send({ error: 'Job not found' });
    }
    await logAdminAction(adminIp, 'unflag_job', 'job', id);
    return reply.send({ success: true });
  }
);

app.get(
  '/v1/admin/jobs/:id/reports',
  { preHandler: [adminSecretMiddleware] },
  async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = await DB.prepare('SELECT id FROM jobs WHERE id = ?').bind(id).first();
    if (!job) {
      return reply.status(404).send({ error: 'Job not found' });
    }
    const reports = await DB.prepare(
      `SELECT reporter_ip, reason, created_at
       FROM job_reports
       WHERE job_id = ? ORDER BY created_at ASC`
    )
      .bind(id)
      .all();
    return reply.send({ job_id: id, reports: reports.results });
  }
);

app.get(
  '/v1/admin/audit-log',
  { preHandler: [adminSecretMiddleware] },
  async (request, reply) => {
    const limitParam = parseInt((request.query as any)?.limit || '50', 10);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 200) : 50;
    const actions = await DB.prepare(
      `SELECT id, admin_ip, action, target_type, target_id, details, created_at
       FROM admin_actions
       ORDER BY created_at DESC LIMIT ?`
    )
      .bind(limit)
      .all();
    return reply.send({ actions: actions.results });
  }
);

app.get(
  '/v1/admin/stats',
  { preHandler: [adminSecretMiddleware] },
  async (request, reply) => {
    const totals = await DB.prepare(
        `SELECT
           (SELECT COUNT(*)::int FROM jobs) AS total_jobs,
           (SELECT COUNT(*)::int FROM jobs WHERE is_flagged = true) AS total_flagged_jobs,
           (SELECT COUNT(*)::int FROM jobs
              WHERE is_flagged = false
                AND created_at < NOW() - (INTERVAL '1 day' * ?)
           ) AS total_stale_jobs,
           (SELECT COUNT(*)::int FROM job_reports) AS total_reports`
      )
        .bind(PULL_MAX_JOB_AGE_DAYS)
        .first();
    return reply.send({ ...(totals ?? {}) });
  }
);

app.get('/', async (request, reply) => {
  return reply.send({
    name: 'CareerAgent API',
    version: process.env.GIT_COMMIT_HASH || 'unknown',
    docs: 'https://github.com/koteshrv/career-agent-api/blob/main/API_REFERENCE.md',
    repo: 'https://github.com/koteshrv/career-agent-api',
    health: '/health',
  });
});

app.get('/health', async (request, reply) => {
  const version = process.env.GIT_COMMIT_HASH || 'unknown';
  try {
    await DB.prepare('SELECT 1').first();
    return reply.status(200).send({ status: 'ok', database: 'ok', version });
  } catch {
    return reply.status(503).send({ status: 'degraded', database: 'unreachable', version });
  }
});

app.setErrorHandler((error: FastifyError, request, reply) => {
  request.log.error(error);
  const statusCode =
    typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 500;
  const message = statusCode < 500 ? error.message : 'Internal server error';
  return reply.status(statusCode).send({ error: message, requestId: request.id });
});

export default app;
