import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import Fastify, { FastifyRequest, FastifyReply, FastifyError } from 'fastify';
import { DB } from "./db";
import { checkRateLimit } from "./redis";
import crypto from 'node:crypto';
import { DB } from './db';
import { checkRateLimit } from './redis';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';

const TRUSTED_IP_HEADER = (process.env.TRUSTED_IP_HEADER || '').toLowerCase();
const IP_SALT = process.env.IP_SALT || 'career-agent-ip-salt-v1';
const CLIENT_HMAC_SECRET = process.env.CLIENT_HMAC_SECRET || 'career-agent-hmac-secret-v1';
const ENFORCE_CLIENT_HMAC = process.env.ENFORCE_CLIENT_HMAC === 'true';

function getTrustedClientIp(request: { headers: Record<string, string | string[] | undefined> }): string | undefined {
export function getTrustedClientIp(request: { headers: Record<string, string | string[] | undefined> }): string | undefined {
  if (!TRUSTED_IP_HEADER) return undefined;
  const value = request.headers[TRUSTED_IP_HEADER];
  return typeof value === 'string' ? value : undefined;
}

export function hashClientIp(ip: string): string {
  return crypto.createHash('sha256').update(ip + IP_SALT).digest('hex');
}

export function sanitizeText(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\0/g, '').trim() : '';
}

export function escapeLike(str: string): string {
  return str.replace(/[%_\\]/g, '\\$&');
}

export function isValidUuid(str: unknown): str is string {
  return typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str.trim());
}

export function computeJobFingerprint(url: string, title: string): string {
  let canonicalUrl = url.trim();
  try {
    const parsed = new URL(canonicalUrl);
    let pathname = parsed.pathname;
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }
    canonicalUrl = `${parsed.protocol}//${parsed.hostname.toLowerCase()}${pathname}${parsed.search}`;
  } catch {}
  const normalizedTitle = title.trim().toLowerCase();
  return crypto.createHash('sha256').update(`${canonicalUrl}|${normalizedTitle}`).digest('hex');
}

export function computeContentHash(description: string): string {
  return crypto.createHash('sha256').update(description.trim()).digest('hex');
}

export function detectAtsProvider(hostname: string): string {
  const h = hostname.toLowerCase();
  if (h.includes('greenhouse.io')) return 'greenhouse';
  if (h.includes('lever.co')) return 'lever';
  if (h.includes('myworkdayjobs.com')) return 'workday';
  if (h.includes('ashbyhq.com')) return 'ashby';
  if (h.includes('smartrecruiters.com')) return 'smartrecruiters';
  if (h.includes('workable.com')) return 'workable';
  if (h.includes('icims.com')) return 'icims';
  if (h.includes('oraclecloud.com')) return 'oraclecloud';
  if (h.includes('gem.com')) return 'gem';
  if (h.includes('mokahr.com')) return 'mokahr';
  return 'custom';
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
  bodyLimit: 10 * 1024 * 1024,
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
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'x-admin-key',
    'x-node-id',
    'x-app-version',
    'x-app-type',
    'x-app-os',
    'x-app-arch',
    'x-career-agent-timestamp',
    'x-career-agent-signature',
  ],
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


const REPORTS_TO_FLAG_JOB = 3;
const MAX_FIELD_LENGTH = 512;
const MAX_URL_LENGTH = 2048;
const MAX_JD_LENGTH = 64 * 1024; // 64 KB
const MAX_METADATA_LENGTH = 16 * 1024; // 16 KB
const PULL_MAX_JOB_AGE_DAYS = 60;
const VALID_WORKPLACE_TYPES = new Set(['remote', 'hybrid', 'onsite']);
const VALID_REPORT_REASONS = new Set(['dead_link', 'already_closed', 'spam_or_scam', 'incorrect_metadata']);

/**
 * Verifies optional or enforced HMAC signature from client containers
 */
function verifyHmacSignature(request: FastifyRequest, reply: FastifyReply): boolean {
  const signature = request.headers['x-career-agent-signature'] as string | undefined;
  const timestampHeader = request.headers['x-career-agent-timestamp'] as string | undefined;

  if (ENFORCE_CLIENT_HMAC || signature) {
    if (!signature || !timestampHeader) {
      reply.status(401).send({ error: 'Missing client signature or timestamp headers' });
      return false;
    }
    const ts = parseInt(timestampHeader, 10);
    if (isNaN(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 60) {
      reply.status(401).send({ error: 'Client timestamp expired or out of bounds (>60s skew)' });
      return false;
    }
    const payloadStr = JSON.stringify(request.body || {});
    const expectedSig = crypto
      .createHmac('sha256', CLIENT_HMAC_SECRET)
      .update(`${ts}:${payloadStr}`)
      .digest('hex');

    const sigBuf = Buffer.from(signature, 'hex');
    const expBuf = Buffer.from(expectedSig, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      reply.status(401).send({ error: 'Invalid client signature' });
      return false;
    }
  }
  return true;
}

/**
 * Validates and sanitizes structured metadata
 */
function validateStructuredMetadata(meta: unknown): Record<string, any> | null {
  if (meta === undefined || meta === null) return {};
  if (typeof meta !== 'object' || Array.isArray(meta)) return null;
  const jsonStr = JSON.stringify(meta);
  if (jsonStr.length > MAX_METADATA_LENGTH) return null;
  return meta as Record<string, any>;
}

/**
 * POST /v1/jobs
 * Ingests a batch of jobs with canonical fingerprinting, rich metadata, and consensus upsert.
 */
app.post('/v1/jobs', async (request, reply) => {
  if (!verifyHmacSignature(request, reply)) return;

  const jobs = (request.body as any)?.jobs;
  
  // Fetch allowed domains from the database
  if (!jobs || !Array.isArray(jobs)) {
    return reply.status(400).send({ error: 'Invalid payload, expected array of jobs' });
  }
  if (jobs.length > 5000) {
    return reply.status(413).send({ error: 'Payload too large. Maximum 5000 jobs allowed per request.' });
  }

  // Fetch allowed domains from database
  const allowedDomainsRows = await DB.prepare('SELECT domain FROM allowed_domains WHERE is_active = true').all();
  const allowedDomains = allowedDomainsRows.results.map((r: any) => r.domain);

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
    return allowedDomains.some((d: string) => domain === d || domain.endsWith('.' + d));
  };
  if (!jobs || !Array.isArray(jobs)) {
    return reply.status(400).send({ error: 'Invalid payload, expected array of jobs' });
  }
  if (jobs.length > 5000) {
    return reply.status(413).send({ error: 'Payload too large. Maximum 5000 jobs allowed per request.' });
  }

  const uploaderIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';
  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const uploaderIpHash = hashClientIp(rawIp);

  // Client Node Telemetry
  const rawNodeId = request.headers['x-node-id'] as string | undefined;
  const uploaderNodeId = isValidUuid(rawNodeId) ? rawNodeId : null;
  const appType = sanitizeText(request.headers['x-app-type']) || 'cli';
  const appVersion = sanitizeText(request.headers['x-app-version']) || 'unknown';
  const appOs = sanitizeText(request.headers['x-app-os']) || null;
  const appArch = sanitizeText(request.headers['x-app-arch']) || null;
  const countryCodeHdr = sanitizeText(request.headers['cf-ipcountry']).slice(0, 2).toUpperCase() || null;

  const isValidField = (v: unknown): v is string =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_FIELD_LENGTH;
    typeof v === 'string' && sanitizeText(v).length > 0 && sanitizeText(v).length <= MAX_FIELD_LENGTH;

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
  // Filter valid jobs
  const validJobs: any[] = [];
  for (const job of jobs) {
    if (!job || typeof job !== 'object') continue;

    const company = sanitizeText(job.company);
    const title = sanitizeText(job.title);
    const url = sanitizeText(job.url);
    if (!isValidField(company) || !isValidField(title) || !url || !isValidJobUrl(url)) {
      continue;
    }

    const location = job.location !== undefined && job.location !== null ? sanitizeText(job.location) : null;
    if (location && location.length > MAX_FIELD_LENGTH) continue;

    const rawDesc = typeof job.raw_description === 'string' ? sanitizeText(job.raw_description) : null;
    if (rawDesc && Buffer.byteLength(rawDesc, 'utf-8') > MAX_JD_LENGTH) {
      continue; // Exceeds 64KB JD cap
    }

    const validatedMeta = validateStructuredMetadata(job.structured_metadata);
    if (validatedMeta === null) {
      continue; // Exceeds 16KB or invalid JSON
    }

    // Determine fingerprint
    let fingerprint = typeof job.job_fingerprint === 'string' && /^[0-9a-f]{64}$/i.test(job.job_fingerprint.trim())
      ? job.job_fingerprint.trim().toLowerCase()
      : computeJobFingerprint(url, title);

    // ATS Provider
    let atsProvider = typeof job.ats_provider === 'string' ? sanitizeText(job.ats_provider).slice(0, 32).toLowerCase() : '';
    if (!atsProvider) {
      try {
        atsProvider = detectAtsProvider(new URL(url).hostname);
      } catch {
        atsProvider = 'custom';
      }
    }

    const externalJobId = typeof job.external_job_id === 'string' ? sanitizeText(job.external_job_id).slice(0, 128) : null;
    const applyUrl = typeof job.apply_url === 'string' && job.apply_url.length <= MAX_URL_LENGTH ? sanitizeText(job.apply_url) : null;
    const workplaceType = typeof job.workplace_type === 'string' && VALID_WORKPLACE_TYPES.has(job.workplace_type.toLowerCase())
      ? job.workplace_type.toLowerCase()
      : 'onsite';
    const countryCode = typeof job.country_code === 'string' ? sanitizeText(job.country_code).slice(0, 2).toUpperCase() : null;
    const employmentType = typeof job.employment_type === 'string' ? sanitizeText(job.employment_type).slice(0, 16).toLowerCase() : 'full_time';
    const contentHash = rawDesc ? computeContentHash(rawDesc) : null;

    let postedAt: string | null = null;
    if (typeof job.posted_at === 'string' && !isNaN(Date.parse(job.posted_at))) {
      postedAt = new Date(job.posted_at).toISOString();
    }

    validJobs.push({
      id: crypto.randomUUID(),
      job_fingerprint: fingerprint,
      company,
      title,
      location,
      url,
      apply_url: applyUrl,
      ats_provider: atsProvider,
      external_job_id: externalJobId,
      workplace_type: workplaceType,
      country_code: countryCode,
      employment_type: employmentType,
      raw_description: rawDesc,
      content_hash: contentHash,
      structured_metadata: JSON.stringify(validatedMeta),
      posted_at: postedAt,
    });
  }

  const invalidSkipped = jobs.length - validJobs.length;
  if (invalidSkipped > 0 && validJobs.length === 0) {
      return reply.status(400).send({ error: 'No valid jobs provided. Ensure URLs are from supported ATS domains.' });
    return reply.status(400).send({ error: 'No valid jobs provided. Ensure URLs are from supported ATS domains and within size limits.' });
  }

  let creditsEarned = 0;
  // Update client_nodes if uploaderNodeId present
  if (uploaderNodeId) {
    try {
      await DB.prepare(
        `INSERT INTO client_nodes (
          node_id, app_type, app_version, os, arch, country_code, ip_hash, total_jobs_pushed, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (node_id) DO UPDATE SET
          last_seen_at = CURRENT_TIMESTAMP,
          app_version = EXCLUDED.app_version,
          total_jobs_pushed = client_nodes.total_jobs_pushed + EXCLUDED.total_jobs_pushed,
          ip_hash = EXCLUDED.ip_hash,
          country_code = COALESCE(EXCLUDED.country_code, client_nodes.country_code)`
      ).bind(uploaderNodeId, appType, appVersion, appOs, appArch, countryCodeHdr, uploaderIpHash, validJobs.length).run();
    } catch (err) {
      request.log.warn({ err }, 'Failed to upsert client node telemetry');
    }
  }

  let jobsAccepted = 0;
  let failed = 0;

  const stmts = [];
  const insertJobStmt = DB.prepare(
    'INSERT INTO jobs (id, company, title, location, url, uploader_ip) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
    `INSERT INTO jobs (
      id, job_fingerprint, company, title, location, url, apply_url,
      ats_provider, external_job_id, workplace_type, country_code, employment_type,
      raw_description, content_hash, structured_metadata,
      uploader_node_id, uploader_ip_hash, posted_at, last_verified_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, CURRENT_TIMESTAMP
    )
    ON CONFLICT (job_fingerprint) DO UPDATE SET
      last_verified_at = CURRENT_TIMESTAMP,
      verification_count = jobs.verification_count + 1,
      raw_description = COALESCE(jobs.raw_description, EXCLUDED.raw_description),
      content_hash = COALESCE(jobs.content_hash, EXCLUDED.content_hash),
      apply_url = COALESCE(jobs.apply_url, EXCLUDED.apply_url),
      posted_at = COALESCE(jobs.posted_at, EXCLUDED.posted_at),
      structured_metadata = CASE 
        WHEN jobs.structured_metadata = '{}'::jsonb OR jobs.structured_metadata IS NULL 
        THEN EXCLUDED.structured_metadata 
        ELSE jobs.structured_metadata || EXCLUDED.structured_metadata 
      END`
  );

  for (const job of validJobs) {
    const jobId = crypto.randomUUID();
    stmts.push(
      insertJobStmt.bind(jobId, job.company, job.title, job.location ?? null, job.url, uploaderIp)
    );
  }
  const stmts = validJobs.map((j) =>
    insertJobStmt.bind(
      j.id,
      j.job_fingerprint,
      j.company,
      j.title,
      j.location,
      j.url,
      j.apply_url,
      j.ats_provider,
      j.external_job_id,
      j.workplace_type,
      j.country_code,
      j.employment_type,
      j.raw_description,
      j.content_hash,
      j.structured_metadata,
      uploaderNodeId,
      uploaderIpHash,
      j.posted_at
    )
  );

  if (stmts.length > 0) {
    const CHUNK_SIZE = 100;
    for (let i = 0; i < stmts.length; i += CHUNK_SIZE) {
      const chunk = stmts.slice(i, i + CHUNK_SIZE);
      try {
        const results = await DB.batch(chunk);
        for (const result of results) {
          if (result.meta.changes > 0) {
            creditsEarned++;
        for (const res of results) {
          if (res.meta.changes > 0) {
            jobsAccepted++;
          }
        }
      } catch (err) {
        request.log.error({ err }, 'Failed batch insertion');
        failed += chunk.length;
      }
    }
  }

  return reply.send({
    success: true,
    message: `Pushed ${jobs.length} jobs.`,
    jobs_accepted: creditsEarned,
    jobs_accepted: jobsAccepted,
    invalid_skipped: invalidSkipped,
    failed
    failed,
  });
});

/**
 * POST /v1/jobs/check
 * Fast bulk fingerprint lookup endpoint to check existing jobs before LLM extraction.
 */
app.post('/v1/jobs/check', async (request, reply) => {
  const fingerprints = (request.body as any)?.fingerprints;
  if (!fingerprints || !Array.isArray(fingerprints) || fingerprints.length === 0) {
    return reply.status(400).send({ error: 'Invalid payload, expected non-empty array of fingerprints' });
  }
  if (fingerprints.length > 1000) {
    return reply.status(413).send({ error: 'Payload too large. Maximum 1000 fingerprints allowed per request.' });
  }

  const validFps = Array.from(
    new Set(
      fingerprints
        .filter((fp): fp is string => typeof fp === 'string' && /^[0-9a-f]{64}$/i.test(fp.trim()))
        .map((fp) => fp.trim().toLowerCase())
    )
  );

  if (validFps.length === 0) {
    return reply.send({
      success: true,
      indexed: {},
      missing_fingerprints: fingerprints,
    });
  }

  const rows = await DB.prepare(
    `SELECT id, company, title, url, apply_url, job_fingerprint, ats_provider, workplace_type, country_code, employment_type, structured_metadata, posted_at, last_verified_at
     FROM jobs
     WHERE job_fingerprint = ANY(?) AND status = 'active' AND is_flagged = false`
  )
    .bind(validFps)
    .all();

  const indexed: Record<string, any> = {};
  const foundSet = new Set<string>();

  for (const r of rows.results) {
    indexed[r.job_fingerprint] = {
      id: r.id,
      company: r.company,
      title: r.title,
      url: r.url,
      apply_url: r.apply_url,
      job_fingerprint: r.job_fingerprint,
      ats_provider: r.ats_provider,
      workplace_type: r.workplace_type,
      country_code: r.country_code,
      employment_type: r.employment_type,
      structured_metadata: r.structured_metadata,
      posted_at: r.posted_at,
      last_verified_at: r.last_verified_at,
    };
    foundSet.add(r.job_fingerprint);
  }

  const missing_fingerprints = fingerprints.filter(
    (fp) => !foundSet.has(typeof fp === 'string' ? fp.trim().toLowerCase() : fp)
  );

  return reply.send({
    success: true,
    indexed,
    missing_fingerprints,
  });
});

/**
 * GET /v1/jobs
 * Full-text search and feeds across active jobs. Hardcoded max limit: 20.
 */
app.get('/v1/jobs', async (request, reply) => {
  const q = (request.query as any)?.q?.trim();
  const company = (request.query as any)?.company?.trim();
  const sort = (request.query as any)?.sort?.trim(); // 'random' or 'recent'
  const q = sanitizeText((request.query as any)?.q);
  const company = sanitizeText((request.query as any)?.company);
  const workplaceType = sanitizeText((request.query as any)?.workplace_type).toLowerCase();
  const countryCode = sanitizeText((request.query as any)?.country_code).slice(0, 2).toUpperCase();
  const atsProvider = sanitizeText((request.query as any)?.ats_provider).toLowerCase();
  const sort = sanitizeText((request.query as any)?.sort); // 'random' or 'recent'

  const limitParam = parseInt((request.query as any)?.limit || '20', 10);
  const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 20, 1), 20);
  const offset = Math.max(parseInt((request.query as any)?.offset || '0', 10) || 0, 0);
  const includeStale = (request.query as any).include_stale === 'true';
  const requesterIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';

  let jobs;
  
  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const requesterIpHash = hashClientIp(rawIp);

  let query = `
    SELECT id, company, title, location, url, apply_url, ats_provider, workplace_type, country_code, employment_type, job_fingerprint, structured_metadata, verification_count, posted_at, created_at, last_verified_at
    FROM jobs
    WHERE is_flagged = false AND status = 'active'
  `;
  const params: any[] = [];

  if (sort === 'random') {
    // The "pull" logic: random jobs, filtering out ones the user already reported
    jobs = await DB.prepare(
      `SELECT id, company, title, location, url, created_at FROM jobs
       WHERE is_flagged = false
         AND id NOT IN (SELECT job_id FROM job_reports WHERE reporter_ip = ?)
         AND (? OR created_at >= NOW() - (INTERVAL '1 day' * ?))
       ORDER BY RANDOM() LIMIT ? OFFSET ?`
    )
      .bind(requesterIp, includeStale, PULL_MAX_JOB_AGE_DAYS, limit + 1, offset)
      .all();
  } else if (company && company.length > 0) {
    // Exact company filter
    jobs = await DB.prepare(
      `SELECT id, company, title, location, url, created_at
       FROM jobs
       WHERE is_flagged = false AND company ILIKE ?
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(company, limit + 1, offset)
      .all();
  } else if (q && q.length > 0) {
    // Keyword search
    jobs = await DB.prepare(
      `SELECT id, company, title, location, url, created_at
       FROM jobs
       WHERE is_flagged = false AND (title ILIKE ? OR company ILIKE ?)
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(`%${q}%`, `%${q}%`, limit + 1, offset)
      .all();
    query += ` AND id NOT IN (SELECT job_id FROM job_reports WHERE reporter_ip_hash = ?)`;
    params.push(requesterIpHash);
    query += ` AND (? OR created_at >= NOW() - (INTERVAL '1 day' * ?))`;
    params.push(includeStale, PULL_MAX_JOB_AGE_DAYS);
  }

  if (company) {
    query += ` AND company ILIKE ?`;
    params.push(`%${escapeLike(company)}%`);
  }

  if (q) {
    query += ` AND (title ILIKE ? OR company ILIKE ?)`;
    params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`);
  }

  if (workplaceType && VALID_WORKPLACE_TYPES.has(workplaceType)) {
    query += ` AND workplace_type = ?`;
    params.push(workplaceType);
  }

  if (countryCode) {
    query += ` AND country_code = ?`;
    params.push(countryCode);
  }

  if (atsProvider) {
    query += ` AND ats_provider = ?`;
    params.push(atsProvider);
  }

  if (sort === 'random') {
    query += ` ORDER BY RANDOM() LIMIT ? OFFSET ?`;
  } else {
    // No filter — return latest jobs
    jobs = await DB.prepare(
      `SELECT id, company, title, location, url, created_at
       FROM jobs
       WHERE is_flagged = false
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(limit + 1, offset)
      .all();
    query += ` ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  }
  params.push(limit + 1, offset);

  const hasMore = jobs.results.length > limit;
  const toReturn = jobs.results.slice(0, limit);
  const candidates = await DB.prepare(query).bind(...params).all();
  const hasMore = candidates.results.length > limit;
  const toReturn = candidates.results.slice(0, limit);

  return reply.send({
    success: true,
    jobs: toReturn,
    limit,
    offset,
    has_more: hasMore,
  });
});

/**
 * POST /v1/jobs/report
 * Community quality control with taxonomy validation and Trust Score quarantine.
 */
app.post('/v1/jobs/report', async (request, reply) => {
  const body = request.body as any;
  const job_id = body?.job_id;
  const reason = body?.reason;
  const reporterIp = getTrustedClientIp(request) || request.socket?.remoteAddress || 'unknown';
  const jobId = body?.job_id;
  const reason = sanitizeText(body?.reason).toLowerCase();
  const details = typeof body?.details === 'string' ? sanitizeText(body.details).slice(0, MAX_FIELD_LENGTH) : null;

  if (typeof job_id !== 'string' || job_id.length === 0) {
    return reply.status(400).send({ error: 'Missing or invalid job_id' });
  if (!isValidUuid(jobId)) {
    return reply.status(400).send({ error: 'Missing or invalid job_id (expected UUID)' });
  }
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    return reply.status(400).send({ error: 'Invalid reason' });
  if (!VALID_REPORT_REASONS.has(reason)) {
    return reply.status(400).send({
      error: `Invalid reason. Must be one of: ${Array.from(VALID_REPORT_REASONS).join(', ')}`,
    });
  }

  const job = await DB.prepare('SELECT id, is_flagged FROM jobs WHERE id = ?')
    .bind(job_id)
    .first<{ id: string; is_flagged: boolean }>();
  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const reporterIpHash = hashClientIp(rawIp);

  const job = await DB.prepare('SELECT id, is_flagged, uploader_ip_hash, uploader_node_id FROM jobs WHERE id = ?')
    .bind(jobId)
    .first<{ id: string; is_flagged: boolean; uploader_ip_hash: string | null; uploader_node_id: string | null }>();

  if (!job) {
    return reply.status(404).send({ error: 'Job not found' });
  }

  const insert = await DB.prepare(
    'INSERT INTO job_reports (job_id, reporter_ip, reason) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
    'INSERT INTO job_reports (job_id, reporter_ip_hash, reason, details) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'
  )
    .bind(job_id, reporterIp, typeof reason === 'string' ? reason.slice(0, MAX_FIELD_LENGTH) : null)
    .bind(jobId, reporterIpHash, reason, details)
    .run();

  if (insert.meta.changes === 0) {
    return reply.send({ success: true, message: 'You have already reported this job.' });
  }

  const countRow = await DB.prepare(
    'SELECT COUNT(DISTINCT reporter_ip)::int AS report_count FROM job_reports WHERE job_id = ?'
    'SELECT COUNT(DISTINCT reporter_ip_hash)::int AS report_count FROM job_reports WHERE job_id = ?'
  )
    .bind(job_id)
    .bind(jobId)
    .first<{ report_count: number }>();

  const reportCount = countRow?.report_count ?? 0;
  let jobFlagged = false;

  if (reportCount >= REPORTS_TO_FLAG_JOB && job.is_flagged === false) {
    const flagResult = await DB.prepare(
      'UPDATE jobs SET is_flagged = true WHERE id = ? AND is_flagged = false'
    )
      .bind(job_id)
  if (reportCount >= REPORTS_TO_FLAG_JOB && !job.is_flagged) {
    const flagResult = await DB.prepare('UPDATE jobs SET is_flagged = true WHERE id = ? AND is_flagged = false')
      .bind(jobId)
      .run();

    if (flagResult.meta.changes > 0) {
      jobFlagged = true;
    }

    // Mathematical Trust Score calculation
    if (job.uploader_ip_hash) {
      const acceptedRow = await DB.prepare(
        'SELECT COUNT(*)::int AS cnt FROM jobs WHERE uploader_ip_hash = ? AND is_flagged = false'
      )
        .bind(job.uploader_ip_hash)
        .first<{ cnt: number }>();

      const reportedRow = await DB.prepare(
        `SELECT COUNT(DISTINCT r.job_id)::int AS cnt 
         FROM job_reports r 
         JOIN jobs j ON r.job_id = j.id 
         WHERE j.uploader_ip_hash = ?`
      )
        .bind(job.uploader_ip_hash)
        .first<{ cnt: number }>();

      const accepted = acceptedRow?.cnt ?? 0;
      const reported = reportedRow?.cnt ?? 0;
      const total = accepted + reported;
      const trustScore = total > 0 ? accepted / (accepted + 5 * reported) : 1.0;

      if (job.uploader_node_id) {
        const isQuarantined = trustScore < 0.7 && total >= 20;
        await DB.prepare(
          'UPDATE client_nodes SET trust_score = ?, is_quarantined = ? WHERE node_id = ?'
        )
          .bind(trustScore.toFixed(3), isQuarantined, job.uploader_node_id)
          .run();
      }
    }
  }

  return reply.send({
    success: true,
    report_count: reportCount,
    reports_needed_to_flag: REPORTS_TO_FLAG_JOB,
    job_flagged: jobFlagged,
  });
});

/**
 * POST /v1/telemetry/heartbeat
 * Background node heartbeat for reporting scraper error rates and health metrics.
 */
app.post('/v1/telemetry/heartbeat', async (request, reply) => {
  const body = request.body as any;
  const nodeId = body?.node_id;
  if (!isValidUuid(nodeId)) {
    return reply.status(400).send({ error: 'Valid node_id (UUID) is required' });
  }

  const appType = sanitizeText(body?.app_type) || 'cli';
  const appVersion = sanitizeText(body?.app_version) || 'unknown';
  const os = sanitizeText(body?.os) || null;
  const arch = sanitizeText(body?.arch) || null;
  const pythonVersion = sanitizeText(body?.python_version) || null;
  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const ipHash = hashClientIp(rawIp);
  const countryCode = sanitizeText(request.headers['cf-ipcountry']).slice(0, 2).toUpperCase() || null;

  await DB.prepare(
    `INSERT INTO client_nodes (
      node_id, app_type, app_version, os, arch, python_version, country_code, ip_hash, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT (node_id) DO UPDATE SET
      last_seen_at = CURRENT_TIMESTAMP,
      app_version = EXCLUDED.app_version,
      os = COALESCE(EXCLUDED.os, client_nodes.os),
      arch = COALESCE(EXCLUDED.arch, client_nodes.arch),
      python_version = COALESCE(EXCLUDED.python_version, client_nodes.python_version),
      ip_hash = EXCLUDED.ip_hash,
      country_code = COALESCE(EXCLUDED.country_code, client_nodes.country_code)`
  )
    .bind(nodeId, appType, appVersion, os, arch, pythonVersion, countryCode, ipHash)
    .run();

  return reply.send({ status: 'ok', acknowledged: true });
});

/**
 * GET /v1/companies
 * Company directory with pagination and safe fuzzy search.
 */
app.get('/v1/companies', async (request, reply) => {
  const q = (request.query as any)?.q?.trim();
  const q = sanitizeText((request.query as any)?.q);
  const limitParam = parseInt((request.query as any)?.limit || '100', 10);
  const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 100, 1), 500);
  const offset = Math.max(parseInt((request.query as any)?.offset || '0', 10) || 0, 0);

  let rows;
  if (q && q.length > 0) {
    rows = await DB.prepare(
      `SELECT company, COUNT(*)::int AS job_count
       FROM jobs
       WHERE is_flagged = false AND company ILIKE ?
       WHERE is_flagged = false AND status = 'active' AND company ILIKE ?
       GROUP BY company
       ORDER BY job_count DESC
       LIMIT ? OFFSET ?`
    )
      .bind(`%${q}%`, limit + 1, offset)
      .bind(`%${escapeLike(q)}%`, limit + 1, offset)
      .all();
  } else {
    rows = await DB.prepare(
      `SELECT company, COUNT(*)::int AS job_count
       FROM jobs
       WHERE is_flagged = false
       WHERE is_flagged = false AND status = 'active'
       GROUP BY company
       ORDER BY job_count DESC
       LIMIT ? OFFSET ?`
    )
      .bind(limit + 1, offset)
      .all();
  }

  const hasMore = rows.results.length > limit;
  const toReturn = rows.results.slice(0, limit);

  return reply.send({ companies: toReturn, limit, offset, has_more: hasMore });
});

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
