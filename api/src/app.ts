import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import Fastify, { FastifyRequest, FastifyReply, FastifyError } from 'fastify';
import crypto from 'node:crypto';
import { DB } from './db';
import { checkRateLimit } from './redis';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';

const TRUSTED_IP_HEADER = (process.env.TRUSTED_IP_HEADER || '').toLowerCase();
const IP_SALT = process.env.IP_SALT || 'career-agent-ip-salt-v1';
const CLIENT_HMAC_SECRET = process.env.CLIENT_HMAC_SECRET || 'career-agent-hmac-secret-v1';
const ENFORCE_CLIENT_HMAC = process.env.ENFORCE_CLIENT_HMAC === 'true';
const APP_VERSION = process.env.APP_VERSION || process.env.npm_package_version || '1.0.0';

export function getTrustedClientIp(request: { headers: Record<string, string | string[] | undefined> }): string | undefined {
  if (!TRUSTED_IP_HEADER) return undefined;
  const value = request.headers[TRUSTED_IP_HEADER];
  return typeof value === 'string' ? value : undefined;
}

export function isPrivateIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/, '').trim();
  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return true;
  if (clean.startsWith('10.') || clean.startsWith('192.168.')) return true;
  if (clean.startsWith('172.')) {
    const parts = clean.split('.');
    const second = parseInt(parts[1], 10);
    if (!isNaN(second) && second >= 16 && second <= 31) return true;
  }
  return false;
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
  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress;
  if (rawIp && isPrivateIp(rawIp)) {
    // Local LAN, loopback, or internal Docker traffic bypasses rate limiting
    return;
  }
  const ip = getTrustedClientIp(request);
  if (ip) {
    const limit = parseInt(process.env.RATE_LIMIT_MAX || '100', 10);
    const windowSecs = parseInt(process.env.RATE_LIMIT_WINDOW_SECS || '60', 10);
    const isAllowed = await checkRateLimit(ip, limit, windowSecs);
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

const VALID_REMOTE_POLICIES = new Set(['remote', 'hybrid', 'onsite']);

/**
 * Validates and strictly sanitizes structured metadata against the OpenAPI StructuredMetadata schema.
 * Rejects or strips any arbitrary/unknown keys and strictly enforces field types.
 */
function validateStructuredMetadata(meta: unknown): Record<string, any> | null {
  if (meta === undefined || meta === null) return {};
  if (typeof meta !== 'object' || Array.isArray(meta)) return null;

  const raw = meta as Record<string, any>;
  const clean: Record<string, any> = {};

  // yoe_min & yoe_max (integers 0..50)
  if (raw.yoe_min !== undefined && raw.yoe_min !== null) {
    const val = Number(raw.yoe_min);
    if (!Number.isInteger(val) || val < 0 || val > 50) return null;
    clean.yoe_min = val;
  }
  if (raw.yoe_max !== undefined && raw.yoe_max !== null) {
    const val = Number(raw.yoe_max);
    if (!Number.isInteger(val) || val < 0 || val > 50) return null;
    clean.yoe_max = val;
  }

  // seniority (string, max 64 chars)
  if (typeof raw.seniority === 'string' && raw.seniority.trim().length > 0) {
    clean.seniority = sanitizeText(raw.seniority).slice(0, 64);
  }

  // tech_stack (array of clean strings, max 50 items)
  if (Array.isArray(raw.tech_stack)) {
    clean.tech_stack = raw.tech_stack
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => sanitizeText(s).slice(0, 64))
      .slice(0, 50);
  }

  // required_skills (array of clean strings, max 50 items)
  if (Array.isArray(raw.required_skills)) {
    clean.required_skills = raw.required_skills
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => sanitizeText(s).slice(0, 64))
      .slice(0, 50);
  }

  // remote_policy (enum: remote, hybrid, onsite)
  if (typeof raw.remote_policy === 'string') {
    const pol = raw.remote_policy.trim().toLowerCase();
    if (VALID_REMOTE_POLICIES.has(pol)) {
      clean.remote_policy = pol;
    }
  }

  // location_restrictions (array of strings, max 20 items)
  if (Array.isArray(raw.location_restrictions)) {
    clean.location_restrictions = raw.location_restrictions
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .map((s) => sanitizeText(s).slice(0, 128))
      .slice(0, 20);
  }

  // clearance_required (boolean)
  if (typeof raw.clearance_required === 'boolean') {
    clean.clearance_required = raw.clearance_required;
  }

  // visa_sponsorship (boolean)
  if (typeof raw.visa_sponsorship === 'boolean') {
    clean.visa_sponsorship = raw.visa_sponsorship;
  }

  // salary_min & salary_max (positive numbers)
  if (typeof raw.salary_min === 'number' && Number.isFinite(raw.salary_min) && raw.salary_min >= 0) {
    clean.salary_min = Math.round(raw.salary_min);
  }
  if (typeof raw.salary_max === 'number' && Number.isFinite(raw.salary_max) && raw.salary_max >= 0) {
    clean.salary_max = Math.round(raw.salary_max);
  }

  // currency (3-letter currency code, e.g. USD, EUR, INR)
  if (typeof raw.currency === 'string') {
    const curr = raw.currency.trim().toUpperCase().slice(0, 3);
    if (/^[A-Z]{3}$/.test(curr)) {
      clean.currency = curr;
    }
  }

  const jsonStr = JSON.stringify(clean);
  if (jsonStr.length > MAX_METADATA_LENGTH) return null;
  return clean;
}

/**
 * POST /v1/jobs
 * Ingestion endpoint for community users, Chrome extension, and scouts.
 * Submissions are enqueued into the separate `job_submissions` staging table for verification.
 * Accepts either a single job object or a batch: { jobs: [...] }.
 */
app.post('/v1/jobs', async (request, reply) => {
  const body = request.body as any;
  if (!body || typeof body !== 'object') {
    return reply.status(400).send({ error: 'Invalid request body, expected JSON object' });
  }

  // Support both single job payload or { jobs: [...] } batch payload
  const rawList: any[] = Array.isArray(body.jobs) ? body.jobs : [body];
  if (rawList.length === 0) {
    return reply.status(400).send({ error: 'Empty jobs payload provided' });
  }
  if (rawList.length > 5000) {
    return reply.status(413).send({ error: 'Payload exceeds maximum limit of 5,000 jobs per request.' });
  }

  // Fetch allowed domains from database
  const allowedDomainsRows = await DB.prepare('SELECT domain FROM allowed_domains WHERE is_active = true').all();
  const allowedDomains = allowedDomainsRows.results.map((r: any) => r.domain);

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const submitterIpHash = hashClientIp(rawIp);
  const rawNodeId = request.headers['x-node-id'] as string | undefined;
  const submitterNodeId = isValidUuid(rawNodeId) ? rawNodeId : null;

  const insertSubmissionStmt = DB.prepare(
    `INSERT INTO job_submissions (
      job_fingerprint, company, title, url, location, country_code, workplace_type, ats_provider,
      raw_description, cleaned_description, structured_metadata, submitter_ip_hash, submitter_node_id, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, 'pending', CURRENT_TIMESTAMP)
    ON CONFLICT (job_fingerprint) DO UPDATE SET
      submission_count = job_submissions.submission_count + 1,
      cleaned_description = COALESCE(job_submissions.cleaned_description, EXCLUDED.cleaned_description),
      country_code = COALESCE(job_submissions.country_code, EXCLUDED.country_code),
      last_submitted_at = CURRENT_TIMESTAMP`
  );

  const validStmts: any[] = [];
  let firstFingerprint: string | null = null;

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const url = sanitizeText(item.url);
    const title = sanitizeText(item.title);
    const company = sanitizeText(item.company);

    if (!url || !title || !company) continue;
    if (url.length > MAX_URL_LENGTH || title.length > MAX_FIELD_LENGTH || company.length > MAX_FIELD_LENGTH) continue;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') continue;
    } catch {
      continue;
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    const isAllowedDomain = allowedDomains.some((d: string) => hostname === d || hostname.endsWith('.' + d));
    if (!isAllowedDomain) continue;

    const location = item.location ? sanitizeText(item.location).slice(0, MAX_FIELD_LENGTH) : null;
    const rawCc = typeof item.country_code === 'string' ? item.country_code.trim().toUpperCase() : null;
    let countryCode = rawCc && /^[A-Z]{2}$/.test(rawCc) ? rawCc : null;
    if (!countryCode && location) {
      if (/\b(bengaluru|bangalore|hyderabad|pune|mumbai|chennai|delhi|noida|gurgaon|gurugram|kolkata|ahmedabad|india)\b/i.test(location)) {
        countryCode = 'IN';
      }
    }

    const rawDesc = typeof item.raw_description === 'string' ? sanitizeText(item.raw_description).slice(0, MAX_JD_LENGTH) : null;
    const cleanedDesc = typeof item.cleaned_description === 'string'
      ? sanitizeText(item.cleaned_description).slice(0, MAX_JD_LENGTH)
      : (typeof item.ai_summary === 'string'
        ? sanitizeText(item.ai_summary).slice(0, MAX_JD_LENGTH)
        : (typeof item.summary === 'string'
          ? sanitizeText(item.summary).slice(0, MAX_JD_LENGTH)
          : null));

    const validatedMeta = validateStructuredMetadata(item.structured_metadata) || {};
    const workplaceType = typeof item.workplace_type === 'string' && VALID_WORKPLACE_TYPES.has(item.workplace_type.toLowerCase())
      ? item.workplace_type.toLowerCase()
      : 'onsite';

    const fingerprint = typeof item.job_fingerprint === 'string' && /^[0-9a-f]{64}$/i.test(item.job_fingerprint.trim())
      ? item.job_fingerprint.trim().toLowerCase()
      : computeJobFingerprint(url, title);

    if (!firstFingerprint) firstFingerprint = fingerprint;

    let atsProvider = typeof item.ats_provider === 'string' ? sanitizeText(item.ats_provider).slice(0, 32).toLowerCase() : '';
    if (!atsProvider) {
      try {
        atsProvider = detectAtsProvider(hostname);
      } catch {
        atsProvider = 'custom';
      }
    }

    validStmts.push(
      insertSubmissionStmt.bind(
        fingerprint,
        company,
        title,
        url,
        location,
        countryCode,
        workplaceType,
        atsProvider,
        rawDesc,
        cleanedDesc,
        JSON.stringify(validatedMeta),
        submitterIpHash,
        submitterNodeId
      )
    );
  }

  if (validStmts.length === 0) {
    return reply.status(400).send({
      error: 'No valid jobs in payload. Required: company, title, and supported ATS URL.',
    });
  }

  const CHUNK_SIZE = 100;
  let accepted = 0;
  for (let i = 0; i < validStmts.length; i += CHUNK_SIZE) {
    const chunk = validStmts.slice(i, i + CHUNK_SIZE);
    try {
      const results = await DB.batch(chunk);
      accepted += results.length;
    } catch (err) {
      request.log.error({ err }, 'Failed batch insertion into job_submissions');
    }
  }

  return reply.status(202).send({
    success: true,
    message: `Received and queued ${accepted} job(s) in staging for verification.`,
    jobs_queued: accepted,
    invalid_skipped: rawList.length - validStmts.length,
    job_fingerprint: rawList.length === 1 ? firstFingerprint : undefined,
  });
});

/**
 * POST /v1/jobs/check
 * Fast bulk fingerprint lookup endpoint to check existing jobs before LLM extraction.
 */
app.post('/v1/jobs/check', async (request, reply) => {
  const fingerprints = (request.body as any)?.fingerprints ?? (request.body as any)?.job_fingerprints;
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
 * Full-text search and feeds across active jobs. Hardcoded max limit: 20, max depth: 100.
 */
app.get('/v1/jobs', async (request, reply) => {
  const rawQ = typeof (request.query as any)?.q === 'string' ? (request.query as any).q : '';
  const qTerms = rawQ
    .split(',')
    .map((term: string) => sanitizeText(term).trim())
    .filter((term: string) => term.length > 0)
    .slice(0, 5); // cap at 5 terms to prevent query explosion
  const company = sanitizeText((request.query as any)?.company);
  const workplaceType = sanitizeText((request.query as any)?.workplace_type).toLowerCase();
  const rawCountry = sanitizeText((request.query as any)?.country || (request.query as any)?.country_code);
  const rawLocation = sanitizeText((request.query as any)?.location);
  const atsProvider = sanitizeText((request.query as any)?.ats_provider).toLowerCase();
  const sort = sanitizeText((request.query as any)?.sort); // 'random' or 'recent'

  const limitParam = parseInt((request.query as any)?.limit || '20', 10);
  const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 20, 1), 20);
  const offset = Math.max(parseInt((request.query as any)?.offset || '0', 10) || 0, 0);
  const includeStale = (request.query as any).include_stale === 'true';

  // Anti-scraping hard depth ceiling: strictly reject deep pagination attempts
  const MAX_SEARCH_DEPTH = 100;
  if (offset + limit > MAX_SEARCH_DEPTH) {
    return reply.status(400).send({
      error: 'Search depth limit reached (maximum 100 results). Please refine your filter criteria.',
    });
  }

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const requesterIpHash = hashClientIp(rawIp);

  const isIndia = (rawCountry && rawCountry.toUpperCase() === 'IN') ||
                  (rawLocation && (rawLocation.toLowerCase().includes('india') || rawLocation.toUpperCase() === 'IN'));

  const hasFilter = Boolean(
    qTerms.length > 0 ||
    company ||
    (workplaceType && VALID_WORKPLACE_TYPES.has(workplaceType)) ||
    rawCountry ||
    rawLocation ||
    atsProvider
  );

  // Predefined Curated Diverse Feed (Max 1 job per company) when no filters are passed
  // Returns lightweight card fields to minimize traffic and latency
  if (!hasFilter && sort !== 'random') {
    reply.header('Cache-Control', 'public, max-age=300'); // 5-minute CDN edge cache
    const diverseQuery = `
      WITH ranked_jobs AS (
        SELECT id, company, title, location, url, apply_url, ats_provider, workplace_type, country_code, employment_type, job_fingerprint, verification_count, posted_at, created_at, last_verified_at,
               ROW_NUMBER() OVER (PARTITION BY LOWER(TRIM(company)) ORDER BY posted_at DESC NULLS LAST, created_at DESC) as rn
        FROM jobs
        WHERE is_flagged = false AND status = 'active'
      )
      SELECT id, company, title, location, url, apply_url, ats_provider, workplace_type, country_code, employment_type, job_fingerprint, verification_count, posted_at, created_at, last_verified_at
      FROM ranked_jobs
      WHERE rn <= 1
      ORDER BY posted_at DESC NULLS LAST, created_at DESC
      LIMIT ? OFFSET ?
    `;
    const candidates = await DB.prepare(diverseQuery).bind(limit + 1, offset).all();
    const hasMore = candidates.results.length > limit && (offset + limit < MAX_SEARCH_DEPTH);
    const toReturn = candidates.results.slice(0, limit);

    return reply.send({
      success: true,
      jobs: toReturn,
      limit,
      offset,
      has_more: hasMore,
    });
  }

  let query = `
    SELECT id, company, title, location, url, apply_url, ats_provider, workplace_type, country_code, employment_type, job_fingerprint, verification_count, posted_at, created_at, last_verified_at
    FROM jobs
    WHERE is_flagged = false AND status = 'active'
  `;
  const params: any[] = [];

  if (sort === 'random') {
    query += ` AND id NOT IN (SELECT job_id FROM job_reports WHERE reporter_ip_hash = ?)`;
    params.push(requesterIpHash);
    query += ` AND (? OR created_at >= NOW() - (INTERVAL '1 day' * ?))`;
    params.push(includeStale, PULL_MAX_JOB_AGE_DAYS);
  }

  if (company) {
    query += ` AND company ILIKE ?`;
    params.push(`%${escapeLike(company)}%`);
  }

  // Deep search across: title, company, JD description, and structured AI skills/tech_stack metadata
  if (qTerms.length > 0) {
    const termClauses = qTerms.map(() => `(
      title ILIKE ?
      OR company ILIKE ?
      OR COALESCE(cleaned_description, raw_description, '') ILIKE ?
      OR structured_metadata::text ILIKE ?
    )`).join(' OR ');

    query += ` AND (${termClauses})`;
    for (const term of qTerms) {
      const qPattern = `%${escapeLike(term)}%`;
      params.push(qPattern, qPattern, qPattern, qPattern);
    }
  }

  if (workplaceType && VALID_WORKPLACE_TYPES.has(workplaceType)) {
    query += ` AND workplace_type = ?`;
    params.push(workplaceType);
  }

  // Location / Country filter with smart India expansion & remote/NULL fallback
  if (isIndia) {
    query += ` AND (
      country_code = 'IN'
      OR location ILIKE '%India%'
      OR location ILIKE '%Bangalore%'
      OR location ILIKE '%Bengaluru%'
      OR location ILIKE '%Hyderabad%'
      OR location ILIKE '%Pune%'
      OR location ILIKE '%Gurgaon%'
      OR location ILIKE '%Gurugram%'
      OR location ILIKE '%Noida%'
      OR location ILIKE '%Delhi%'
      OR location ILIKE '%Mumbai%'
      OR location ILIKE '%Chennai%'
      OR ((workplace_type = 'remote' OR location IS NULL OR location ILIKE '%remote%') AND (country_code IS NULL OR country_code = 'IN'))
    )`;
  } else if (rawCountry) {
    const cc = rawCountry.slice(0, 2).toUpperCase();
    query += ` AND (country_code = ? OR (workplace_type = 'remote' AND country_code IS NULL))`;
    params.push(cc);
  } else if (rawLocation) {
    query += ` AND (location ILIKE ? OR (workplace_type = 'remote' AND location IS NULL))`;
    params.push(`%${escapeLike(rawLocation)}%`);
  }

  if (atsProvider) {
    query += ` AND ats_provider = ?`;
    params.push(atsProvider);
  }

  if (sort === 'random') {
    query += ` ORDER BY RANDOM() LIMIT ? OFFSET ?`;
  } else {
    query += ` ORDER BY posted_at DESC NULLS LAST, created_at DESC LIMIT ? OFFSET ?`;
  }
  params.push(limit + 1, offset);

  const candidates = await DB.prepare(query).bind(...params).all();
  const hasMore = candidates.results.length > limit && (offset + limit < MAX_SEARCH_DEPTH);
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
 * GET /v1/jobs/:id
 * Retrieve full details for a single job posting by UUID or 64-char fingerprint,
 * including full cleaned markdown JD and validated AI structured metadata.
 */
app.get('/v1/jobs/:id', async (request, reply) => {
  const idParam = (request.params as any)?.id?.trim();
  if (!idParam) {
    return reply.status(400).send({ error: 'Missing job id' });
  }

  let job: any = null;
  if (isValidUuid(idParam)) {
    job = await DB.prepare(`
      SELECT id, company, title, location, url, apply_url, ats_provider, workplace_type, country_code,
             employment_type, job_fingerprint, cleaned_description, raw_description, structured_metadata,
             verification_count, posted_at, created_at, last_verified_at
      FROM jobs
      WHERE id = ? AND is_flagged = false AND status = 'active'
    `).bind(idParam).first();
  } else if (/^[0-9a-f]{64}$/i.test(idParam)) {
    job = await DB.prepare(`
      SELECT id, company, title, location, url, apply_url, ats_provider, workplace_type, country_code,
             employment_type, job_fingerprint, cleaned_description, raw_description, structured_metadata,
             verification_count, posted_at, created_at, last_verified_at
      FROM jobs
      WHERE job_fingerprint = ? AND is_flagged = false AND status = 'active'
    `).bind(idParam.toLowerCase()).first();
  } else {
    return reply.status(400).send({ error: 'Invalid job id format (expected UUID or 64-char fingerprint)' });
  }

  if (!job) {
    return reply.status(404).send({ error: 'Job not found or no longer active' });
  }

  return reply.send({
    success: true,
    job,
  });
});

/**
 * GET /v1/countries
 * Aggregated active job counts grouped by ISO 3166-1 alpha-2 country code.
 * Used by frontends to populate dynamic country filter dropdowns.
 */
const regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });

app.get('/v1/countries', async (request, reply) => {
  reply.header('Cache-Control', 'public, max-age=1800'); // 30-minute CDN/browser edge cache

  const result = await DB.prepare(`
    SELECT UPPER(country_code) AS code, COUNT(*)::int AS count
    FROM jobs
    WHERE is_flagged = false AND status = 'active' AND country_code IS NOT NULL AND length(trim(country_code)) = 2
    GROUP BY UPPER(country_code)
    ORDER BY count DESC
  `).all();

  const countries = result.results.map((row: any) => {
    const code = String(row.code || '').toUpperCase();
    let name = code;
    try {
      name = regionDisplayNames.of(code) || code;
    } catch {
      name = code;
    }
    return {
      code,
      name,
      count: Number(row.count) || 0,
    };
  });

  return reply.send({
    success: true,
    countries,
  });
});

/**
 * POST /v1/jobs/report
 * Community quality control with taxonomy validation and Trust Score quarantine.
 */
app.post('/v1/jobs/report', async (request, reply) => {
  const body = request.body as any;
  const jobId = body?.job_id;
  const reason = sanitizeText(body?.reason).toLowerCase();
  const details = typeof body?.details === 'string' ? sanitizeText(body.details).slice(0, MAX_FIELD_LENGTH) : null;

  if (!isValidUuid(jobId)) {
    return reply.status(400).send({ error: 'Missing or invalid job_id (expected UUID)' });
  }
  if (!body?.reason || typeof body.reason !== 'string' || !VALID_REPORT_REASONS.has(reason)) {
    return reply.status(400).send({
      error: `Missing or invalid report reason. Reason is required and must be one of: ${Array.from(VALID_REPORT_REASONS).join(', ')}`,
    });
  }

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const reporterIpHash = hashClientIp(rawIp);

  const job = await DB.prepare('SELECT id, is_flagged, uploader_ip_hash, uploader_node_id FROM jobs WHERE id = ?')
    .bind(jobId)
    .first<{ id: string; is_flagged: boolean; uploader_ip_hash: string | null; uploader_node_id: string | null }>();

  if (!job) {
    return reply.status(404).send({ error: 'Job not found' });
  }

  const insert = await DB.prepare(
    'INSERT INTO job_reports (job_id, reporter_ip_hash, reason, details) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'
  )
    .bind(jobId, reporterIpHash, reason, details)
    .run();

  if (insert.meta.changes === 0) {
    return reply.send({ success: true, message: 'You have already reported this job.' });
  }

  const countRow = await DB.prepare(
    'SELECT COUNT(DISTINCT reporter_ip_hash)::int AS report_count FROM job_reports WHERE job_id = ?'
  )
    .bind(jobId)
    .first<{ report_count: number }>();

  const reportCount = countRow?.report_count ?? 0;
  let jobFlagged = false;

  if (reportCount >= REPORTS_TO_FLAG_JOB && !job.is_flagged) {
    const flagResult = await DB.prepare("UPDATE jobs SET is_flagged = true, status = 'expired' WHERE id = ? AND is_flagged = false")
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
 * POST /v1/telemetry/funnel
 * Ingests anonymous candidate pipeline stage transitions.
 */
app.post('/v1/telemetry/funnel', async (request, reply) => {
  const body = request.body as any;
  if (!body || typeof body !== 'object') {
    return reply.status(400).send({ error: 'Invalid request body' });
  }

  const jobFingerprint = sanitizeText(body.job_fingerprint);
  const companySlug = sanitizeText(body.company_slug).toLowerCase();
  const outcome = sanitizeText(body.outcome).toUpperCase();
  const appliedAtStr = body.applied_at;
  const responseAtStr = body.response_at;
  const daysToResponseRaw = body.days_to_response;

  if (!jobFingerprint || !companySlug || !outcome || !appliedAtStr) {
    return reply.status(400).send({ error: 'Missing required fields: job_fingerprint, company_slug, outcome, applied_at' });
  }

  const VALID_OUTCOMES = new Set(['INTERVIEW', 'REJECTED', 'OFFER', 'GHOSTED']);
  if (!VALID_OUTCOMES.has(outcome)) {
    return reply.status(400).send({ error: `Invalid outcome. Must be one of: ${Array.from(VALID_OUTCOMES).join(', ')}` });
  }

  const appliedAt = new Date(appliedAtStr);
  if (isNaN(appliedAt.getTime())) {
    return reply.status(400).send({ error: 'Invalid applied_at timestamp' });
  }

  let responseAt: Date | null = null;
  if (responseAtStr) {
    const parsed = new Date(responseAtStr);
    if (!isNaN(parsed.getTime())) {
      responseAt = parsed;
    }
  }

  let daysToResponse: number | null = null;
  if (daysToResponseRaw !== undefined && daysToResponseRaw !== null) {
    const d = Number(daysToResponseRaw);
    if (Number.isFinite(d) && d >= 0) {
      daysToResponse = Math.round(d * 10) / 10;
    }
  } else if (responseAt) {
    const diffMs = responseAt.getTime() - appliedAt.getTime();
    if (diffMs >= 0) {
      daysToResponse = Math.round((diffMs / (1000 * 60 * 60 * 24)) * 10) / 10;
    }
  }

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const reporterHash = hashClientIp(rawIp);

  await DB.prepare(
    `INSERT INTO hiring_telemetry (
      job_fingerprint, company_slug, applied_at, response_at, outcome, days_to_response, reporter_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(jobFingerprint, companySlug, appliedAt.toISOString(), responseAt ? responseAt.toISOString() : null, outcome, daysToResponse, reporterHash)
    .run();

  // Update company_intelligence aggregated stats
  const stats = await DB.prepare(
    `SELECT 
      COUNT(*)::int AS total_apps,
      COUNT(*) FILTER (WHERE outcome = 'INTERVIEW')::int AS interviews,
      COUNT(*) FILTER (WHERE outcome = 'REJECTED')::int AS rejections,
      COUNT(*) FILTER (WHERE outcome = 'GHOSTED')::int AS ghosts,
      AVG(days_to_response)::numeric(5,1) AS avg_days
    FROM hiring_telemetry
    WHERE company_slug = ?`
  )
    .bind(companySlug)
    .first<{ total_apps: number; interviews: number; rejections: number; ghosts: number; avg_days: number | null }>();

  if (stats && stats.total_apps > 0) {
    const ghostScore = Math.round((stats.ghosts / stats.total_apps) * 100) / 100;
    await DB.prepare(
      `INSERT INTO company_intelligence (
        company_slug, company_name, total_applications, interview_count, rejection_count, ghost_score, median_response_days, last_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT (company_slug) DO UPDATE SET
        total_applications = EXCLUDED.total_applications,
        interview_count = EXCLUDED.interview_count,
        rejection_count = EXCLUDED.rejection_count,
        ghost_score = EXCLUDED.ghost_score,
        median_response_days = EXCLUDED.median_response_days,
        last_updated_at = CURRENT_TIMESTAMP`
    )
      .bind(companySlug, companySlug, stats.total_apps, stats.interviews, stats.rejections, ghostScore, stats.avg_days)
      .run();
  }

  return reply.status(201).send({ success: true, recorded: true });
});

/**
 * GET /v1/intelligence/company/:slug
 * Returns aggregated hiring velocity, ghost scores, and application friction.
 */
app.get('/v1/intelligence/company/:slug', async (request, reply) => {
  const slug = sanitizeText((request.params as any)?.slug).toLowerCase();
  if (!slug || slug.length === 0) {
    return reply.status(400).send({ error: 'Missing company slug parameter' });
  }

  const row = await DB.prepare(
    `SELECT company_slug, company_name, total_applications, interview_count, rejection_count, ghost_score, median_response_days, friction_category, last_updated_at
     FROM company_intelligence
     WHERE company_slug = ?`
  )
    .bind(slug)
    .first<any>();

  if (!row) {
    return reply.status(404).send({ error: 'Company intelligence not found for slug: ' + slug });
  }

  const interviewRate = row.total_applications > 0 ? Math.round((row.interview_count / row.total_applications) * 100) / 100 : 0;
  const rejectionRate = row.total_applications > 0 ? Math.round((row.rejection_count / row.total_applications) * 100) / 100 : 0;

  return reply.send({
    success: true,
    intelligence: {
      company_slug: row.company_slug,
      company_name: row.company_name,
      total_applications: row.total_applications,
      interview_rate: interviewRate,
      rejection_rate: rejectionRate,
      ghost_score: row.ghost_score,
      median_response_days: row.median_response_days,
      friction_category: row.friction_category,
      last_updated_at: row.last_updated_at,
    },
  });
});

/**
 * POST /v1/boards/discover
 * Ingests newly spotted ATS career boards from browser extensions and scouts.
 */
app.post('/v1/boards/discover', async (request, reply) => {
  const body = request.body as any;
  const rawUrl = sanitizeText(body?.ats_url);
  const provider = sanitizeText(body?.provider).toLowerCase();

  if (!rawUrl || !provider) {
    return reply.status(400).send({ error: 'Missing ats_url or provider' });
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return reply.status(400).send({ error: 'Invalid URL protocol' });
    }
  } catch {
    return reply.status(400).send({ error: 'Malformed ats_url' });
  }

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';
  const reporterHash = hashClientIp(rawIp);

  await DB.prepare(
    `INSERT INTO discovered_boards (ats_url, provider, discovered_by_hash, status, first_seen_at)
     VALUES (?, ?, ?, 'PENDING_VERIFY', CURRENT_TIMESTAMP)
     ON CONFLICT (ats_url) DO NOTHING`
  )
    .bind(parsed.toString(), provider.slice(0, 32), reporterHash)
    .run();

  return reply.status(202).send({ success: true, message: 'Discovered board queued for verification' });
});

app.get('/', async (request, reply) => {
  return reply.send({
    name: 'CareerAgent API',
    version: APP_VERSION,
    status: 'online',
    health: '/health',
  });
});

app.get('/health', async (request, reply) => {
  try {
    await DB.prepare('SELECT 1').first();
    return reply.status(200).send({ status: 'ok', database: 'ok', version: APP_VERSION });
  } catch {
    return reply.status(503).send({ status: 'degraded', database: 'unreachable', version: APP_VERSION });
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
