import Fastify, { FastifyRequest, FastifyError, FastifyReply } from 'fastify';
import crypto from 'node:crypto';
import net from 'node:net';
import { config } from './config';
import { DB, firstWithinBudget, pool, readPool, bgPool } from './db';
import { dedupeRows } from './search/dedupe';
import { GROUP_KEY, JOB_FLAG_COLUMNS, MAX_GROUP_MEMBERS, withGroupInfo, type LocationPref } from './groups';
import { listingSignals } from './saas/listing-signals';
import { statsRoutes } from './stats';
import { citiesRoutes } from './cities';
import { logoRoutes } from './logos';
import { feedSnapshotRoutes, snapKeyFor, snapshotFresh } from './feedSnapshots';
import { checkRateLimit, incrementCounter, redis } from './redis';
import { timed, timingHeader, timingStore } from './timing';
import { resetWarm, warmCached } from './warm';
import { notifyAdmins } from './notify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifyJwt from '@fastify/jwt';
import { saasPlugin } from './saas';
import { recordResponse } from './apiMetrics';
import { emit, flushEvents } from './events';
import { rankByShownScore } from './saas/matching';
import { getProfile } from './saas/profile';
import { peekUser, readCookie, sha256, SESSION_COOKIE } from './saas/session';
import { logRequestError } from './errorLog';
import { payCond, noticeCond } from './search/pay';
import { filtersFromParams, parseQuery, type NlFilters } from './search/nlquery';
import { buildPlan, cheapPlan, flagsSql, hasQuoted, isFull, loosePlan, rankRows, rarity, scoreCand, strongestUnits, suggestions, textCond, windowHits, windowSize, windowTier, type Cand, type Frag, type Plan } from './search/rank';
import {
  CAP_REASON, cacheControlFor, chargeQuota, principalFor, quotaExhausted, resultCaps, secondsToUtcMidnight, seoPrincipalFor,
  type Principal,
} from './quota';
import { verifyNodeToken } from './saas/nodeTokens';
import { jobPostingLd, sitemapIndex, urlset, SITEMAP_SHARD } from './seo';

export function getTrustedClientIp(request: { headers: Record<string, string | string[] | undefined> }): string | undefined {
  if (!config.trustedIpHeader) return undefined;
  const value = request.headers[config.trustedIpHeader];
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

/**
 * The identity a client IP counts as, for rate limits and for "distinct
 * reporter" checks. An IPv4 address is itself. An IPv6 address is reduced to
 * its /64: providers hand each customer at least a /64, so the 2^64 addresses
 * inside one are a single person, not that many independent clients.
 */
export function ipKey(ip: string): string {
  const clean = ip.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (!net.isIPv6(clean)) return clean;
  const [head, tail] = clean.split('::');
  const before = head ? head.split(':') : [];
  const after = tail ? tail.split(':') : [];
  const groups = clean.includes('::')
    ? [...before, ...Array(Math.max(8 - before.length - after.length, 0)).fill('0'), ...after]
    : before;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

export function hashClientIp(ip: string): string {
  return crypto.createHmac('sha256', config.ipSalt).update(ipKey(ip)).digest('hex');
}

export function sanitizeText(v: unknown): string {
  // toWellFormed: a lone UTF-16 surrogate is valid in a JS string but rejected
  // by Postgres JSONB, where it would fail the insert of every row sharing
  // its transaction.
  return typeof v === 'string' ? v.replace(/\0/g, '').toWellFormed().trim() : '';
}

export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function escapeLike(str: string): string {
  return str.replace(/[%_\\]/g, '\\$&');
}

/** A Postgres regex matching `text` as whole words, case-insensitively with ~*: "IN" does not match "Indiana". */
export function locationPattern(text: string): string {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `(^|\\W)${escaped}(\\W|$)`;
}

export function isValidUuid(str: unknown): str is string {
  return typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str.trim());
}

const TRACKING_PARAM_KEYS = new Set(['gh_src', 'source', 'ref', 'refid', 'trackingid']);

function isTrackingParam(key: string): boolean {
  const k = key.toLowerCase();
  return k.startsWith('utm_') || TRACKING_PARAM_KEYS.has(k);
}

/**
 * The URL form a job's identity is computed from. Shared rule with
 * career-agent-seeder (fetcher/fingerprint.py) and career-agent
 * (backend/services/jd_fetcher.py); test/fingerprint-vectors.json is the same
 * file in all three repos. Works on the raw string — nothing is decoded or
 * re-encoded — so every implementation produces identical bytes:
 *   1. trim; 2. lowercase scheme + authority; 3. drop trailing "/" from the path;
 *   4. drop utm_* / gh_src / source / ref / refId / trackingId query params
 *      (case-insensitive), keep the rest raw and in order;
 *   5. keep the fragment only when it contains "/" (a client-side route such as
 *      RippleHire's "#detail/job/123"); drop plain anchors ("#apply").
 */
export function canonicalizeJobUrl(url: string): string {
  let s = url.trim();
  if (!s) return '';
  const hash = s.indexOf('#');
  const fragment = hash >= 0 ? s.slice(hash + 1) : '';
  if (hash >= 0) s = s.slice(0, hash);
  const qmark = s.indexOf('?');
  const query = qmark >= 0 ? s.slice(qmark + 1) : '';
  if (qmark >= 0) s = s.slice(0, qmark);
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*)([\s\S]*)$/.exec(s);
  let out = (m ? m[1].toLowerCase() + m[2] : s).replace(/\/+$/, '');
  const kept = query.split('&').filter((p) => p !== '' && !isTrackingParam(p.split('=')[0]));
  if (kept.length) out += '?' + kept.join('&');
  if (fragment.includes('/')) out += '#' + fragment;
  return out;
}

/** A job's identity: sha256 of its canonical URL. The title is not part of it. */
export function computeJobFingerprint(url: string): string {
  return crypto.createHash('sha256').update(canonicalizeJobUrl(url)).digest('hex');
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

// Query strings on these paths carry secrets: OAuth codes and state, unsubscribe tokens.
const SECRET_QUERY_PATHS = /^\/v1\/(auth|digest)\//;

/** The request as logged. */
export function serializeRequest(req: { method: string; url: string; headers: Record<string, any>; socket?: { remoteAddress?: string } }) {
  const ip = getTrustedClientIp(req) || req.socket?.remoteAddress;
  return {
    method: req.method,
    // The Telegram webhook's secret is its last path segment.
    url: SECRET_QUERY_PATHS.test(req.url) ? req.url.split('?')[0] : req.url.replace(/^\/v1\/telegram\/webhook\/[^?]*/, '/v1/telegram/webhook/***'),
    host: req.headers.host,
    // The keyed hash, as stored in the database: enough to follow one client through the logs, not to name it.
    client: ip ? hashClientIp(ip).slice(0, 16) : undefined,
  };
}

const app = Fastify({
  logger: { serializers: { req: serializeRequest } },
  trustProxy: false,
  bodyLimit: 10 * 1024 * 1024,
  genReqId: () => crypto.randomUUID(),
});

const SITE_CORS = {
  origin: (origin: string | undefined, cb: (err: Error | null, allow: boolean) => void) => {
    if (!origin || config.allowedOrigins.includes(origin)) { cb(null, true); } else { cb(null, false); }
  },
  // Authorization carries the reader JWT every browser client sends; without
  // it here the preflight passes but the request itself never leaves the browser.
  // x-node-token is for self-hosted installs, which call server-side; listed so
  // a browser-based tool can send one too.
  allowedHeaders: ['Content-Type', 'Authorization', 'x-node-id', 'x-node-token', 'x-visitor-id'],
  methods: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  // The SaaS routes (src/saas) authenticate with the ca_session cookie.
  credentials: true,
  maxAge: 600,
};
app.register(cors, () => (req: FastifyRequest, cb: (err: Error | null, options: any) => void) =>
  cb(null, SITE_CORS));

app.register(fastifyJwt, { secret: config.jwtSecret });

/** Constant-time compare of a header against a configured secret. Empty secret: never matches. */
export function secretEquals(given: unknown, expected: string): boolean {
  if (!expected || typeof given !== 'string') return false;
  const digest = (s: string) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(digest(given), digest(expected));
}

/** The load-test key (x-api-key, LOADTEST_API_KEY): passes authentication and skips the per-IP limits and quotas. */
export const isLoadtestKey = (request: FastifyRequest) => secretEquals(request.headers['x-api-key'], config.loadtestApiKey);

app.decorate('authenticate', async (request: FastifyRequest, reply: any) => {
  // Trusted nodes (the seeder, cron jobs) have no browser to solve a Turnstile
  // challenge with, so they send the shared NODE_API_KEY instead of a JWT.
  if (secretEquals(request.headers['x-api-key'], config.nodeApiKey) || isLoadtestKey(request)) return;
  // Self-hosted installs: a per-user token from POST /v1/account/node-tokens.
  if (request.headers['x-node-token'] && (await verifyNodeToken(request.headers['x-node-token']))) return;
  try {
    const p = await request.jwtVerify<{ ip?: string }>();
    // The token belongs to the network it was issued on: a copy used from another address is as good as none.
    const ip = getTrustedClientIp(request);
    if (p.ip && ip && p.ip !== hashClientIp(ip)) throw new Error('token issued to another address');
  } catch (err) {
    return reply.status(401).send({ error: 'Unauthorized: Missing or invalid session token' });
  }
});

app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
});

const REPORTS_TO_FLAG_JOB = 3;
const MAX_FIELD_LENGTH = 512;
const MAX_URL_LENGTH = 2048;
const MAX_METADATA_LENGTH = 16 * 1024; // 16 KB
// The default feed (no filters): the newest posting of each company, the same 200 for everyone, public and not counted.
const DEFAULT_FEED_SIZE = 200;
const MAX_SEARCH_DEPTH = DEFAULT_FEED_SIZE; // offset + limit, unfiltered feed
// A filtered search can page much deeper: a candidate matching 2-3% of the index needs every match, while
// rebuilding the whole index this way means enumerating filter combinations, which is slow and shows up in
// the read alerts below.
const FILTERED_SEARCH_DEPTH = 10_000;
// Filters that only slice the index broadly (country, workplace type, ATS, posting age) page no deeper than this:
// country=IN alone is most of the index. A narrowing filter (q, company, location) gets FILTERED_SEARCH_DEPTH.
const BROAD_SEARCH_DEPTH = 2_000;
const FILTERED_PAGE_SIZE = 50;
const EXCERPT_CHARS = 2000;
// Diverse ordering: at most this many postings per company in each "round" before the next company's turn.
const PER_COMPANY_ROUND = 3;
const MIN_INTELLIGENCE_REPORTERS = 3; // distinct reporters before a company's numbers are published
const COMPANIES_PAGE_SIZE = 50;
// The company aggregate costs the database ~500 ms on 250,000 jobs, so it is
// worth caching — but the totals built from it are the headline numbers on the
// web app's landing page ("Search 38,755 jobs / 53 companies"), and half an
// hour of staleness on top of the same again in the browser made a growing
// index look frozen. Five minutes, matching the job routes' max-age.
const COMPANIES_CACHE_MS = 5 * 60_000;
// Requests per client per rolling day after which the admins are told. Far
// above what a person reads in a day; a bulk copier passes it quickly.
// Nothing is blocked: many real users can share one address, so these stay
// alerts until real traffic shows what an enforced limit should be.
const READ_ALERTS = {
  detail: { bucket: 'reads-detail', threshold: 2_000, label: 'job-detail' },
  list: { bucket: 'reads-list', threshold: 3_000, label: 'job-search' },
};
const VALID_WORKPLACE_TYPES = new Set(['remote', 'hybrid', 'onsite']);
const VALID_REPORT_REASONS = new Set(['dead_link', 'already_closed', 'spam_or_scam', 'incorrect_metadata']);
const FINGERPRINT_RE = /^[0-9a-f]{64}$/i;

// Per-client budgets for the unauthenticated write routes, on top of the
// blanket limit. Every write is anonymous, so these are what bound how fast
// one client can grow a table. They only mean something while they sit below
// what the edge proxy already allows per client.
type Budget = { bucket: string; max: number; windowSecs: number };
const BUDGETS = {
  report: { bucket: 'report', max: 10, windowSecs: 60 },
  heartbeat: { bucket: 'heartbeat', max: 10, windowSecs: 60 },
  funnel: { bucket: 'funnel', max: 30, windowSecs: 60 },
  anonSearch: { bucket: 'anon-search', max: 20, windowSecs: 60 },
  discover: { bucket: 'discover', max: 30, windowSecs: 60 },
  autofill: { bucket: 'autofill', max: 30, windowSecs: 60 },
  session: { bucket: 'session', max: 20, windowSecs: 3600 }, // reader tokens minted per client: a person needs one a day
} satisfies Record<string, Budget>;

// Per signed-in account, on top of the per-IP limits: a person types far slower than this.
const USER_BUDGETS = {
  search: { bucket: 'user-search', max: 30, windowSecs: 60 },
  detail: { bucket: 'user-detail', max: 60, windowSecs: 60 },
} satisfies Record<string, Budget>;

/** 429 with Retry-After when a signed-in account is over a USER_BUDGETS limit. Redis down: allowed. */
async function userRateLimited(reply: FastifyReply, p: Principal | null, budget: Budget): Promise<boolean> {
  if (!p?.userId) return false;
  try {
    if (await checkRateLimit(p.userId, budget.max, budget.windowSecs, budget.bucket)) return false;
  } catch {
    return false;
  }
  reply.status(429).header('Retry-After', budget.windowSecs).send({
    error: 'Too many requests in a minute. Wait a moment and try again.',
    code: 'rate_limited',
  });
  return true;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    budget?: Budget;
  }
}

/**
 * Counts `amount` against one of the client's budgets and reports whether the
 * request still fits. Not applied when there is no trusted client IP (no
 * proxy in front, e.g. local development) or when it is a private address
 * (LAN, loopback, other containers). If Redis is unreachable the request is
 * allowed: losing rate limiting for a while is better than the whole API
 * failing with it.
 */
async function withinBudget(request: FastifyRequest, budget: Budget, amount: number = 1): Promise<boolean> {
  const ip = getTrustedClientIp(request);
  if (!ip || isPrivateIp(ip)) return true;
  try {
    return await checkRateLimit(ipKey(ip), budget.max, budget.windowSecs, budget.bucket, amount);
  } catch (err) {
    request.log.warn({ err, bucket: budget.bucket }, 'Rate limiter unavailable, allowing request');
    return true;
  }
}

// The health probe and the payment provider's webhooks (server-to-server, signed) skip the blanket per-IP limit.
// The public SEO surface (/j/:id, sitemaps, robots.txt) is read by crawlers from many addresses and fronted by Cloudflare's edge
// cache (s-maxage); it skips the per-address limit and is bounded by the load shedder above and the edge cache instead.
const exemptFromGlobalLimit = (path: string) =>
  path === '/health' || path.startsWith('/v1/billing/webhooks/') || path.startsWith('/j/') || path === '/sitemap.xml' || path.startsWith('/sitemap-jobs/') || path === '/robots.txt';

// Where a request's time went: a Server-Timing header on every response, and a log field on slow ones. First hook, so
// everything after it runs inside the store. Marks come from src/timing.ts (the caches, stage 1).
const SLOW_REQUEST_MS = 500;
let lastApiErrorEmit = 0;
app.addHook('onRequest', (_request, _reply, done) => { timingStore.run({ start: performance.now(), marks: [] }, () => done()); });
app.addHook('onSend', async (_request, reply, payload) => {
  const timing = timingHeader();
  if (timing) reply.header('Server-Timing', timing);
  return payload;
});
app.addHook('onResponse', async (request, reply) => {
  if (reply.elapsedTime >= SLOW_REQUEST_MS) request.log.info({ timing: reply.getHeader('Server-Timing') }, 'Slow request');
  const route = request.routeOptions?.url ?? '(unmatched)';
  recordResponse(route, reply.statusCode, reply.elapsedTime);
  if (reply.statusCode >= 500 && route !== '/health' && Date.now() - lastApiErrorEmit > 1000) {
    lastApiErrorEmit = Date.now(); // at most one api_error row a second: a failing dependency must not flood the table
    emit({ name: 'api_error', route: `${request.method} ${route}`, status: reply.statusCode, req: request });
  }
  // A 5xx sent without throwing (the error handlers log the thrown ones). Load-shed 503s carry Retry-After and are not errors.
  if (reply.statusCode >= 500 && route !== '/health' && !reply.getHeader('retry-after')) logRequestError(request, reply.statusCode, null, peekUser);
});

// Load shedding: the Pi serves about 15 requests a second. Past SHED_MAX requests in flight, signed-out visitors get a quick
// 503 + Retry-After instead of a slow timeout; a session cookie (signed in) gets twice the room; health and webhooks never shed.
let inFlight = 0, lastShedAlert = 0;
app.addHook('onRequest', async (request, reply) => {
  inFlight++;
  reply.raw.once('close', () => { inFlight--; });
  const path = request.url.split('?')[0];
  if (path === '/health' || path.startsWith('/v1/billing/webhooks/')) return;
  if (inFlight <= (readCookie(request, SESSION_COOKIE) ? config.shedMax * 2 : config.shedMax)) return;
  if (Date.now() - lastShedAlert > 600_000) {
    lastShedAlert = Date.now();
    void notifyAdmins(`Load shedding: ${inFlight} requests in flight (limit ${config.shedMax}). Visitors get a busy page for a moment.`, request.log);
  }
  return reply.status(503).header('Retry-After', 5).header('Cache-Control', 'no-store').send({ error: 'Busy right now, try again in a few seconds', code: 'busy' });
});

app.addHook('onRequest', async (request, reply) => {
  reply.header('x-request-id', request.id);
  if (isLoadtestKey(request)) return;
  const routeBudget = request.routeOptions?.config?.budget;
  const budgets: Budget[] = [
    ...(exemptFromGlobalLimit(request.url.split('?')[0]) ? [] : [{ bucket: 'global', max: config.rateLimitMax, windowSecs: config.rateLimitWindowSecs }]),
    ...(routeBudget ? [routeBudget] : []),
  ];
  for (const budget of budgets) {
    if (!(await withinBudget(request, budget))) {
      return reply.status(429).header('Retry-After', budget.windowSecs).send({ error: 'Too Many Requests' });
    }
  }
});

/**
 * Counts a read against the client's daily total and alerts the admins the
 * moment it reaches the threshold (once per client per window, since the
 * counter equals the threshold exactly once). Never delays or fails the
 * request: it is not awaited, and a Redis failure just skips the count.
 * The alert carries a hash, not the address; the request id leads to the
 * address in the API's own logs.
 */
function trackRead(request: FastifyRequest, kind: keyof typeof READ_ALERTS): void {
  const ip = getTrustedClientIp(request);
  if (!ip || isPrivateIp(ip)) return;
  const { bucket, threshold, label } = READ_ALERTS[kind];
  incrementCounter(ipKey(ip), 86_400, bucket)
    .then((count) => {
      if (count !== threshold) return;
      const country = sanitizeText(request.headers['cf-ipcountry']).slice(0, 2).toUpperCase();
      return notifyAdmins(
        [
          `High read volume: one client has made ${threshold} ${label} requests within 24 hours. Not blocked.`,
          `client: ${hashClientIp(ip).slice(0, 12)}${country ? ` (${country})` : ''}`,
          `request id: ${request.id}`,
        ].join('\n'),
        request.log
      );
    })
    .catch(() => {});
}

// India is the one country matched by place name as well as country_code:
// many postings arrive with a city in `location` and no country. One list,
// used both when a job is submitted and when jobs are searched, matched on
// word boundaries so "India" does not match "Indiana" or "Indianapolis".
const INDIA_PLACES = [
  'india', 'bengaluru', 'bangalore', 'hyderabad', 'pune', 'mumbai', 'chennai', 'delhi',
  'noida', 'gurgaon', 'gurugram', 'kolkata', 'ahmedabad',
].join('|');
export const INDIA_PLACE_SQL_RE = `\\y(${INDIA_PLACES})\\y`; // \y is Postgres's \b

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

  // remote_region: where a remote posting is restricted to, when that is a region rather than a country
  // (the seeder's geo.remote_region: EU, EMEA, AMER, LATAM, APAC). The matcher's open_to reads it.
  if (typeof raw.remote_region === 'string' && /^[A-Z]{2,5}$/.test(raw.remote_region.trim().toUpperCase())) {
    clean.remote_region = raw.remote_region.trim().toUpperCase();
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

  // rules: the seeder's rule-based extraction (its extractor/rules_extract.py), which the matcher's experience filter
  // reads when the AI gave no years. Same shape, no other keys.
  if (raw.rules && typeof raw.rules === 'object' && !Array.isArray(raw.rules)) {
    const r = raw.rules as Record<string, any>;
    const rules: Record<string, any> = {};
    if (Number.isInteger(r.v)) rules.v = r.v;
    for (const k of ['yoe_min', 'yoe_max', 'salary_min', 'salary_max']) {
      if (typeof r[k] === 'number' && Number.isFinite(r[k]) && r[k] >= 0) rules[k] = r[k];
    }
    for (const k of ['seniority', 'currency', 'salary_period', 'workplace', 'education', 'employment_type']) {
      if (typeof r[k] === 'string' && r[k].trim()) rules[k] = sanitizeText(r[k]).slice(0, 32);
    }
    if (typeof r.visa_sponsorship === 'boolean') rules.visa_sponsorship = r.visa_sponsorship;
    if (Array.isArray(r.skills)) {
      rules.skills = r.skills.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s: string) => sanitizeText(s).slice(0, 64)).slice(0, 50);
    }
    if (Object.keys(rules).length) clean.rules = rules;
  }

  const jsonStr = JSON.stringify(clean);
  if (jsonStr.length > MAX_METADATA_LENGTH) return null;
  return clean;
}

/**
 * POST /v1/jobs/check
 * Fast bulk fingerprint lookup endpoint to check existing jobs before LLM extraction.
 */
app.post('/v1/jobs/check', { preValidation: [(app as any).authenticate] }, async (request, reply) => {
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

// The unfiltered feed and the country-only first page are what every visitor's first load asks for: kept in src/warm.ts
// (a reader never waits for a refresh). Quota is still charged per request.
const FEED_CACHE_MS = 5 * 60_000;

/** 429 for a principal that has used its whole daily quota (src/quota.ts). */
function quotaReached(reply: FastifyReply, principal: Principal) {
  const error = principal.tier === 'anon'
    ? 'Daily limit reached. We cap browsing to keep bots out. Sign in to keep going, or wait for midnight UTC.'
    : 'Daily limit reached. We cap browsing to keep bots out. It resets at midnight UTC.';
  return reply.status(429).header('Retry-After', secondsToUtcMidnight()).send({
    error,
    code: 'daily_quota',
    ...(principal.tier ? { reason: principal.tier === 'anon' ? 'sign_in' : principal.tier === 'free' ? 'upgrade' : 'wait' } : {}),
  });
}

/** nl= filters accepted but not applied: no data yet (company type: no classification). */
const NL_NOOP = ['company_type'];

// A database that cannot be reached (as opposed to a query that failed): the primary is down, so writes cannot work.
export const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', '57P01', '57P02', '57P03']);
export function isConnectionError(error: any): boolean {
  const code = String(error?.code ?? '');
  return CONNECTION_ERROR_CODES.has(code) || code.startsWith('08') ||
    /timeout exceeded when trying to connect|Connection terminated|Connection refused/i.test(error?.message ?? '');
}

export function isDbTimeoutOrConnError(error: any): boolean {
  if (!error) return false;
  return error.code === '57014' || isConnectionError(error);
}

const FEED_WINDOW = 20000;
export const DEFAULT_FEED_CACHE = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600, stale-if-error=86400';

const staleFeedFallback = new Map<string, any[]>();
export const resetStaleFeedFallback = () => staleFeedFallback.clear();

/**
 * The country condition on `jobs` (several countries: any of them). A job with a country_code is matched on it only; one
 * without is matched by its location text for India and not at all for the others (a remote job with no country is for
 * the Remote filter, not for every country: the catalogue is worldwide now).
 * `?` placeholders for DB.prepare; null for no countries.
 */
export function countryCondition(countries: string[]): { sql: string; params: any[] } | null {
  const others = countries.filter((c) => c !== 'IN');
  const ors: string[] = [];
  const params: any[] = [];
  if (countries.includes('IN')) {
    ors.push(`country_code = 'IN' OR (country_code IS NULL AND location ~* ?)`);
    params.push(INDIA_PLACE_SQL_RE);
  }
  if (others.length) {
    ors.push(`country_code IN (${others.map(() => '?').join(', ')})`);
    params.push(...others);
  }
  return ors.length ? { sql: ors.map((c) => `(${c})`).join(' OR '), params } : null;
}

/** Cloudflare's CF-IPCountry as a two-letter code; null when absent or one of its non-countries (XX unknown, T1 Tor). */
export function ipCountry(request: FastifyRequest): string | null {
  const c = sanitizeText(request.headers['cf-ipcountry']).toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' && c !== 'T1' ? c : null;
}

/** True for a query flag sent as 1 or true (include_hidden, anywhere). */
const flagParam = (v: unknown) => v === '1' || v === 'true';

/**
 * The default feed: the newest posting of each company, at most DEFAULT_FEED_SIZE, newest first; `country`: only jobs
 * there. Jobs the seeder hid (hidden_reason) are left out unless `includeHidden`.
 */
export async function defaultFeed(country?: string | null, includeHidden = false): Promise<any[]> {
  const key = `default:${country ?? ''}:${includeHidden ? 'all' : 'visible'}`;
  const cond = country ? countryCondition([country]) : null;
  // The newest FEED_WINDOW postings (an index walk) first, then one per company: grouping all 1.2M active jobs took 40 s.
  // A window holds the newest posting of every company in it, so the top DEFAULT_FEED_SIZE companies are the same as before
  // unless fewer than that many companies post in the window (then the feed is shorter, not slower).
  // India matches location text too (a regex), which the index cannot serve: filter the window instead of the table.
  const late = country === 'IN';
  try {
    const jobs = await warmCached(key, FEED_CACHE_MS, async () => timed('feed_db', async () => {
      const res = await withGroupInfo((await DB.read(`
    WITH win AS (
      SELECT id, company, posted_at, created_at, country_code, location, COALESCE(posted_at, created_at) AS sort_at
      FROM jobs
      WHERE is_flagged = false AND status = 'active'${includeHidden ? '' : ' AND hidden_reason IS NULL'}${cond && !late ? ` AND (${cond.sql})` : ''}
      ORDER BY COALESCE(posted_at, created_at) DESC NULLS LAST LIMIT ${late ? FEED_WINDOW * 3 : FEED_WINDOW}
    ), newest AS (
      SELECT DISTINCT ON (company_key(company)) id, sort_at
      FROM win${cond && late ? ` WHERE (${cond.sql})` : ''}
      ORDER BY company_key(company), posted_at DESC NULLS LAST, created_at DESC
    ), page AS (
      SELECT id, sort_at FROM newest ORDER BY sort_at DESC NULLS LAST, id LIMIT ?
    )
    SELECT j.id, j.group_id, j.company, j.title, j.location, j.workplace_type, j.country_code, j.employment_type,
           COALESCE(j.apply_url, j.url) AS url, page.sort_at AS posted_at, ${JOB_FLAG_COLUMNS('j.')}
    FROM page JOIN jobs j ON j.id = page.id
    ORDER BY page.sort_at DESC NULLS LAST, j.id
  `).bind(...(cond?.params ?? []), DEFAULT_FEED_SIZE).all()).results);
      staleFeedFallback.set(key, res);
      return res;
    }), !includeHidden && (!country || country === 'IN'));
    staleFeedFallback.set(key, jobs);
    return jobs;
  } catch (err: any) {
    const lastGood = staleFeedFallback.get(key);
    if (lastGood && isDbTimeoutOrConnError(err)) {
      app.log?.warn?.({ err, key }, 'defaultFeed DB failed, serving stale in-process fallback');
      return lastGood;
    }
    throw err;
  }
}

/**
 * GET /v1/jobs/default
 * The default feed, public: no reader token, not counted against any quota. The first page every visitor sees, before
 * any challenge. Serves the worldwide feed (country null) by default with an edge-cacheable Cache-Control header.
 * An explicit ?country=XX (the web asks /api/geo first) serves that country's feed, also edge-cacheable
 * (Cloudflare caches each query string separately, so country feeds do not collide).
 * `anywhere=1` also serves the worldwide feed. `include_hidden=1` also lists jobs the seeder hid (staffing, scam, junk, ghost).
 */
app.get('/v1/jobs/default', async (request, reply) => {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const asked = typeof query.country === 'string' && /^[A-Za-z]{2}$/.test(query.country) ? query.country.toUpperCase() : null;
  const country = flagParam(query.anywhere) ? null : asked;
  const jobs = await defaultFeed(country, flagParam(query.include_hidden));
  reply.header('Cache-Control', DEFAULT_FEED_CACHE);
  return reply.send({
    success: true,
    jobs: forList(jobs),
    limit: DEFAULT_FEED_SIZE,
    offset: 0,
    has_more: false,
    country,
    country_source: country ? 'request' : null,
  });
});

/** List rows leave out the employer's link: it comes with the opened job, which is counted against the quota. */
const forList = <T extends Record<string, any>>(rows: T[]) => rows.map(({ url: _u, source_url: _s, ...r }) => r);

/** What GET /v1/jobs filters on. `countries`: the effective ones, already defaulted. */
export interface JobSearch {
  qTerms: string[]; softTerms?: string[]; mustSkills?: string[]; company?: string; excludeTerms?: string[]; workplaceType?: string; countries: string[];
  nlf?: NlFilters; city?: string; atsProvider?: string; postedWithinDays?: number;
  includeExcerpt?: boolean; includeHidden?: boolean; sort: 'relevance' | 'recent' | 'diverse'; limit: number; offset: number; pref?: LocationPref;
}

/** The one job search: up to limit + 1 rows (one per group), and the total on the first page (null on later ones). */
// What a job card shows, for the page's rows only: a subquery in the outer SELECT runs after LIMIT, so a broad search
// never reads the metadata of every match.
const CARD_META = `jsonb_strip_nulls(jsonb_build_object(${[
  'seniority', 'yoe_min', 'yoe_max', 'salary_min', 'salary_max', 'currency', 'salary_period', 'notice_period_days',
  'requirements_summary', 'tech_stack', 'required_skills', 'remote_policy', 'cities', 'site_fields',
].map((k) => `'${k}', m.structured_metadata->'${k}'`).join(', ')}))`;

/** Counting stops here: past it the total is "at least this many" (an exact count of 160k matches took 3 s). */
const COUNT_CAP = 1000;
/** How many of a search's newest results the match ordering ranks. */
export const MATCH_POOL = 200;
// Five minutes (was two): warmCached serves the old page while one background load replaces it, so a longer TTL only
// cuts how often the heavy filtered queries run (each key is re-run at most once per TTL while someone reads it).
const SEARCH_CACHE_MS = 5 * 60_000;

/**
 * The match count, or null when it cannot be had quickly. A text count walks no table: the planner's row estimate (EXPLAIN,
 * nothing is read) of at least COUNT_SKIP_ROWS matches answers "COUNT_CAP+" at once (an exact count of a common word was 300 ms
 * warm and 2.5 s cold, reading every match's search vector). Below that, the matches are few enough for the GIN bitmap plan to
 * read only them; if the estimate was too low and that is cancelled, the LIMIT plan (walks an index until it has seen
 * COUNT_CAP + 1 matches, instant for a common word) gets a short turn. Each has its own budget, so the count never holds a page back.
 */
export const COUNT_BUDGET_MS = { bitmapPlan: 300, limitPlan: 150 };
export const COUNT_SKIP_ROWS = COUNT_CAP;
/** The planner's estimate of how many rows `SELECT 1 FROM jobs WHERE <where>` returns, or null when it cannot be had. */
async function estimateRows(where: string, params: any[]): Promise<number | null> {
  try {
    const r = await DB.read(`EXPLAIN (FORMAT JSON) SELECT 1 FROM jobs WHERE ${where}`).bind(...params).all();
    const rows = Number(r.results[0]?.['QUERY PLAN']?.[0]?.Plan?.['Plan Rows']);
    return Number.isFinite(rows) ? rows : null;
  } catch { return null; }
}
function countMatches(sql: string, params: any[]): Promise<{ total?: number; n?: number } | null> {
  const stmt = DB.read(sql).bind(...params);
  return firstWithinBudget([
    () => stmt.allUsingIndex({ timeoutMs: COUNT_BUDGET_MS.bitmapPlan, bitmapOnly: true }),
    () => stmt.allUsingIndex({ timeoutMs: COUNT_BUDGET_MS.limitPlan }),
  ]).then((r) => r?.results[0] ?? null);
}

/** Same searches repeat (popular queries, the same page): five minutes, shared by concurrent readers. */
export const searchJobRows = (search: JobSearch): Promise<SearchResult> =>
  warmCached(`search:${crypto.createHash('sha1').update(JSON.stringify(search)).digest('base64url')}`, SEARCH_CACHE_MS, () => searchJobRowsUncached(search));

/** The ranking CTEs over a `matched` (id, gk, company, posted_at, created_at) set: one representative per group, then each company's rank. */
export const rankedCtes = (memberOrder: string) => `
    reps AS (
      SELECT DISTINCT ON (gk) * FROM matched ORDER BY gk, ${memberOrder}
    ), ranked AS (
      SELECT reps.*, ROW_NUMBER() OVER (
               PARTITION BY company_key(company)
               ORDER BY COALESCE(posted_at, created_at) DESC NULLS LAST, id
             ) AS company_rank
      FROM reps
    )`;
/** The "diverse" order (the default feed): member choice within a group, and the page order. feedSnapshots.ts stores exactly this. */
export const DIVERSE_MEMBER_ORDER = `COALESCE(posted_at, created_at) DESC NULLS LAST, id`;
export const DIVERSE_PAGE_ORDER = `(company_rank - 1) / ${PER_COMPANY_ROUND}, posted_at DESC NULLS LAST, created_at DESC, id`;

/** One search's text-ranking outcome, sent as `search` in the response (see openapi.yaml). */
export interface SearchMeta {
  mode: 'all' | 'partial' | 'none';
  terms: { term: string; jobs: number; capped?: true }[];
  expanded: { from: string; to: string }[];
  suggestions: string[];
  /** Jobs with every word, when the list also holds partial matches. */
  full_matches?: number;
  /** A time budget ran out: this is the best found so far, not everything. */
  partial?: true;
  /** 0-based index of the first step-2 row in the returned list (omitted when no step-2 rows). */
  description_from?: number;
}
type SearchResult = { rows: any[]; total: number | null; totalCapped?: boolean; search?: SearchMeta };

/** The common-word shortcut of rankedSearch scans at most this many of the newest rows, and gives up after this long. */
export const WINDOW_MAX_ROWS = 30_000;
/** ... sized from how many of the newest WINDOW_SAMPLE_ROWS match, and only tried when the planner expects at least WINDOW_MIN_ESTIMATE title matches. */
const WINDOW_SAMPLE_ROWS = 3000, WINDOW_MIN_ESTIMATE = 1000;
const WINDOW_BUDGET_MS = 500;
/** Each retrieval statement may run this long (SQLSTATE 57014 after it); the search then answers with what it has. */
export const SEARCH_BUDGET_MS = 3000;
/** Two-step search: if step 1 (title+company+skills) yields <= this many results, run step 2 (full description). */
export const STEP2_THRESHOLD = 30;
const NEWEST = `COALESCE(posted_at, created_at) + INTERVAL '0' DESC NULLS LAST`;

/**
 * The filters of a search as a WHERE, without its words: the one place the list, the count and every retrieval tier take
 * them from, so they cannot disagree. Typed words are never here; only what the user set with a control.
 */
export function jobFilter(search: JobSearch, hasText: boolean): { where: string; params: any[] } {
  const {
    company = '', excludeTerms = [], workplaceType = '', countries, nlf = {}, city = '', atsProvider = '', mustSkills = [],
    postedWithinDays, includeHidden = false,
  } = search;
  let where = `is_flagged = false AND status = 'active'${includeHidden ? '' : ' AND hidden_reason IS NULL'}`;
  const params: any[] = [];

  // LOWER ... LIKE, not ILIKE: it is what the trigram index (idx_jobs_company_trgm) serves.
  if (company) {
    where += ` AND LOWER(company) LIKE ?`;
    params.push(`%${escapeLike(company.toLowerCase())}%`);
  }
  if (excludeTerms.length > 0) {
    where += ` AND NOT (${excludeTerms.map(() => `title ILIKE ?`).join(' OR ')})`;
    params.push(...excludeTerms.map((t) => `%${escapeLike(t)}%`));
  }
  if (workplaceType) {
    where += ` AND workplace_type = ?`;
    params.push(workplaceType);
  }
  // See countryCondition. An explicit country, else the implied one.
  const cc = countryCondition(countries);
  if (cc) {
    where += ` AND (${cc.sql})`;
    params.push(...cc.params);
  }
  // Filters from `nl=` that have columns (migration 0030). Its skills are scored words, not filters (see the route).
  const alsoRemote = nlf.remote && !nlf.workplace; // "remote ok": the city OR a remote job
  if (nlf.cities?.length) {
    // Jobs the enrichment has not reached (no cities yet) fall back to the location text, as ?location= does.
    // "No city listed" (the city menu's last row) is the jobs with no city at all.
    const noCity = nlf.cities.includes('No city listed');
    const named = nlf.cities.filter((c) => c !== 'No city listed');
    // With "No city listed" the location-text arm is redundant (cities IS NULL already admits those jobs), and it kept the
    // planner from answering the filter off idx_jobs_cities + idx_jobs_visible_nocity.
    const byText = named.length && !noCity;
    where += ` AND (${named.length ? `(cities && ?::text[]${byText ? ' OR (cities IS NULL AND location ~* ?)' : ''})` : 'false'}${noCity ? ' OR cities IS NULL' : ''}${alsoRemote ? ` OR workplace_type = 'remote'` : ''})`;
    if (named.length) params.push(named);
    if (byText) params.push(`(${named.map((c) => locationPattern(c)).join('|')})`);
  }
  // Experience: the job's [yoe_min, yoe_max] overlaps the asked range; a job without one side is open on that side.
  if (nlf.yoe_min !== undefined || nlf.yoe_max !== undefined) {
    where += ` AND (yoe_min IS NULL OR yoe_min <= ?) AND (yoe_max IS NULL OR yoe_max >= ?)`;
    params.push(nlf.yoe_max ?? 1000, nlf.yoe_min ?? 0);
  }
  if (nlf.fresher) where += ` AND (yoe_min IS NULL OR yoe_min <= 1 OR seniority IN ('intern', 'entry'))`;
  const toList = (v: string | string[] | undefined): string[] => {
    if (!v) return [];
    if (Array.isArray(v)) return v;
    return v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  };
  const seniorities = toList(nlf.seniority);
  if (seniorities.length) { where += ` AND seniority = ANY(?::text[])`; params.push(seniorities); }
  // must_skills: every one required. An unenriched job (skills NULL) must name all of them in its text.
  if (mustSkills.length) {
    where += ` AND (skills @> ?::text[] OR (skills IS NULL AND search_tsv @@ (${mustSkills.map(() => `phraseto_tsquery('english', ?)`).join(' && ')})))`;
    params.push(mustSkills, ...mustSkills);
  }
  // Unenriched jobs (category NULL) pass when keyword terms are left to match their text; with none they would all pass.
  const categories = toList(nlf.job_category);
  if (categories.length) { where += ` AND (job_category = ANY(?::text[])${hasText ? ' OR job_category IS NULL' : ''})`; params.push(categories); }
  if (nlf.employment_type) { where += ` AND employment_type = ?`; params.push(nlf.employment_type); }
  // Pay (LPA) and notice live in structured_metadata (src/search/pay.ts); a job that does not say passes.
  if (nlf.salary_lpa_min !== undefined || nlf.salary_lpa_max !== undefined) {
    const pay = payCond(nlf.salary_lpa_min, nlf.salary_lpa_max);
    where += ` AND ${pay.sql}`;
    params.push(...pay.params);
  }
  if (nlf.notice_max_days !== undefined) {
    const n = noticeCond(nlf.notice_max_days);
    where += ` AND ${n.sql}`;
    params.push(...n.params);
  }
  // The city matches as whole words, so "IN" or "Indiana" never match inside "Indianapolis" or "Berlin".
  if (city) {
    where += ` AND (location ~* ? OR (workplace_type = 'remote' AND location IS NULL))`;
    params.push(locationPattern(city));
  }
  if (atsProvider) {
    where += ` AND ats_provider = ?`;
    params.push(atsProvider);
  }
  if (postedWithinDays) {
    where += ` AND COALESCE(posted_at, created_at) >= NOW() - (INTERVAL '1 day' * ?)`;
    params.push(postedWithinDays);
  }
  return { where, params };
}

/** `COUNT_CAP`-capped count of the jobs a WHERE matches (distinct groups, and rows), within the time budgets of countMatches. */
async function countWhere(where: string, params: any[]): Promise<{ total?: number; n?: number } | null> {
  const est = await estimateRows(where, params);
  if (est !== null && est >= COUNT_SKIP_ROWS) return { total: COUNT_CAP, n: COUNT_CAP + 1 };
  return countMatches(`SELECT COUNT(DISTINCT gk)::int AS total, COUNT(*)::int AS n FROM (SELECT ${GROUP_KEY()} AS gk FROM jobs WHERE ${where} LIMIT ${COUNT_CAP + 1}) g`, params);
}

/** The whole ranked search is cached like any other (same words and filters repeat); each page is a slice of one ranked pool. */
async function rankedSearch(search: JobSearch, plan: Plan, filter: { where: string; params: any[] }): Promise<SearchResult> {
  const { includeExcerpt = false, sort, limit, offset, pref = {} } = search;
  const all = plan.units.map((_, i) => i);
  const multi = all.length > 1;
  const need = offset + limit + 1;
  const K = Math.max(300, need * 5);
  const Kp = Math.max(150, need * 2);
  let timedOut = false;
  // `rp` builds every retrieval/count condition. It is `plan` until a text tier runs out of time; then it is `plan` without the
  // multi-word synonym phrases (see cheapPlan), which a cold cache cannot afford, and the answer says so (`partial`).
  let rp = plan, degraded = false;

  // One statement: the newest `k` jobs of each condition (the conditions are tiers or branches), then each candidate's hit bitmasks.
  // `win`: the single condition is read from the newest `win` filtered rows only (see windowTier), under a short budget.
  const retrieve = async (conds: Frag[], k: number, gated: boolean, win?: number): Promise<Cand[]> => {
    const flags = flagsSql(plan);
    const ctes = conds.map((c, i) => `t${i} AS (${win ? windowTier(filter.where, c.sql, win, k) : `SELECT id FROM jobs WHERE ${filter.where} AND ${c.sql}${gated && i > 0 ? ` AND (SELECT count(*) FROM t${i - 1}) < ${k}` : ''} ORDER BY ${NEWEST} LIMIT ${k}`})`);
    const sql = `WITH ${ctes.join(', ')}, c AS (${conds.map((_, i) => `SELECT id FROM t${i}`).join(' UNION ')})
      SELECT j.id, ${GROUP_KEY('j.')} AS gk, j.company, j.title, j.location, (EXTRACT(EPOCH FROM COALESCE(j.posted_at, j.created_at)) * 1000)::float8 AS pa, ${flags.select}
      FROM c JOIN jobs j ON j.id = c.id ${flags.joins}`;
    try {
      const r = await DB.read(sql).bind(...conds.flatMap((c) => [...filter.params, ...c.params]), ...flags.params).allUsingIndex({ timeoutMs: win ? WINDOW_BUDGET_MS : SEARCH_BUDGET_MS });
      return r.results.map((x: any) => ({ ...x, pa: Number(x.pa), tm: Number(x.tm), sm: Number(x.sm), am: Number(x.am), xm: Number(x.xm) }));
    } catch (e: any) {
      if (e?.code !== '57014') throw e;
      timedOut = true;
      return [];
    }
  };

  const sortPool = (cs: Cand[]) => {
    let ord = [...cs];
    if (sort === 'recent') ord.sort((a, b) => b.pa - a.pa);
    else if (sort === 'diverse') {
      const seen = new Map<string, number>();
      const rank = new Map(ord.sort((a, b) => b.pa - a.pa).map((c) => { const k = c.company.trim().toLowerCase(), n = seen.get(k) ?? 0; seen.set(k, n + 1); return [c.id, n] as const; }));
      ord.sort((a, b) => Math.floor(rank.get(a.id)! / PER_COMPANY_ROUND) - Math.floor(rank.get(b.id)! / PER_COMPANY_ROUND) || b.pa - a.pa);
    }
    return dedupeRows(ord, (c) => c.pa);
  };

  // Step 1: typed search on title + company + skills (idx_jobs_step1_tsv).
  // Title tier first (fast GIN on title), then title+company+skills tier.
  const strong = strongestUnits(plan);
  const cheap = cheapPlan(plan);
  let allCond1 = textCond(cheap, strong, 'all', 'step1'), titleCond = textCond(plan, all, 'all', 'title');
  const countFull1 = offset === 0 ? countWhere(`${filter.where} AND ${allCond1.sql}`, [...filter.params, ...allCond1.params]) : Promise.resolve(null);
  const step1ById = new Map<string, Cand>();

  let first1: Cand[] = [];
  if (titleCond.sql !== allCond1.sql) {
    const est = await estimateRows(`${filter.where} AND ${titleCond.sql}`, [...filter.params, ...titleCond.params]);
    let win: number | null = null;
    if (est !== null && est >= WINDOW_MIN_ESTIMATE) {
      const h = await DB.read(windowHits(filter.where, titleCond.sql, WINDOW_SAMPLE_ROWS)).bind(...filter.params, ...titleCond.params).allUsingIndex({ timeoutMs: WINDOW_BUDGET_MS }).catch(() => null);
      win = h ? windowSize(Number(h.results[0]?.hits), WINDOW_SAMPLE_ROWS, K, WINDOW_MAX_ROWS) : null;
    }
    if (win) first1 = await retrieve([titleCond], K, false, win);
    if (first1.length < K) { first1 = []; timedOut = false; }
  }
  if (!first1.length) first1 = await retrieve(titleCond.sql === allCond1.sql ? [allCond1] : [titleCond, allCond1], K, true);
  // Over budget: retry with loosePlan
  if (timedOut && !first1.length && (cheapPlan(plan).slots.length < plan.slots.length || hasQuoted(plan))) {
    rp = loosePlan(plan); degraded = true; timedOut = false;
    allCond1 = textCond(rp, all, 'all', 'step1'); titleCond = textCond(rp, all, 'all', 'title');
    first1 = await retrieve(titleCond.sql === allCond1.sql ? [allCond1] : [titleCond, allCond1], K, true);
  }
  if (timedOut && !first1.length && titleCond.sql !== allCond1.sql) first1 = await retrieve([titleCond], K, false);
  for (const c of first1) step1ById.set(c.id, c);

  let step1Ranked = rankRows(plan, [...step1ById.values()]);
  let step1Ordered = sortPool(step1Ranked.map((r) => r.row));

  // Step 2: if step 1 yields <= STEP2_THRESHOLD (30), also search the full description via search_tsv.
  let step2Ordered: Cand[] = [];
  const step1Ids = new Set(step1Ordered.map((c) => c.id));
  const step1Gks = new Set(step1Ordered.map((c) => c.gk));
  let countFull2: Promise<{ total?: number; n?: number } | null> | null = null;
  let step2Ran = false;

  if (step1Ordered.length <= STEP2_THRESHOLD) {
    step2Ran = true;
    let allCond2 = textCond(cheapPlan(rp), strong, 'all', 'body');
    if (offset === 0) countFull2 = countWhere(`${filter.where} AND ${allCond2.sql}`, [...filter.params, ...allCond2.params]);
    let first2 = await retrieve([allCond2], K, false);
    if (timedOut && !first2.length && (cheapPlan(rp).slots.length < rp.slots.length || hasQuoted(rp))) {
      rp = loosePlan(rp); degraded = true; timedOut = false;
      allCond2 = textCond(rp, all, 'all', 'body');
      first2 = await retrieve([allCond2], K, false);
    }
    const step2ById = new Map<string, Cand>();
    for (const c of first2) {
      if (!step1Ids.has(c.id) && !step1Gks.has(c.gk)) step2ById.set(c.id, c);
    }
    const step2Ranked = rankRows(plan, [...step2ById.values()]);
    step2Ordered = sortPool(step2Ranked.map((r) => r.row)).filter((c) => !step1Ids.has(c.id) && !step1Gks.has(c.gk));
  }

  // Step 2 rows are appended AFTER step 1 rows (not re-ranked into them), de-duplicated by id.
  let ordered = [...step1Ordered, ...step2Ordered];

  let idf: number[] | undefined;
  let df: number[] | null = null;
  let countAny: Promise<any> | null = null;

  // Stage 2 (partial match recovery), only when the full matches do not fill the page: what the words match one by one,
  // then the jobs missing one word, then jobs with any single word.
  if (multi && ordered.length < need && !timedOut) {
    const existingIds = new Set(ordered.map((c) => c.id));
    const existingGks = new Set(ordered.map((c) => c.gk));
    const partialById = new Map<string, Cand>();

    df = await Promise.all(all.map(async (u) => {
      const count = (p: Plan) => { const c = textCond(p, [u], 'all'); return countWhere(`${filter.where} AND ${c.sql}`, [...filter.params, ...c.params]); };
      // A count that timed out is retried on the words alone, not read as "a very common word".
      const r = (await count(rp)) ?? (rp === plan ? await count(cheapPlan(plan)) : null);
      return r ? Number(r.n) : COUNT_CAP + 1;
    }));
    idf = rarity(df, COUNT_CAP + 1);
    const live = all.filter((u) => df![u] > 0);
    const anyCond = textCond(rp, live, 'any');
    if (offset === 0 && live.length) countAny = countWhere(`${filter.where} AND ${anyCond.sql}`, [...filter.params, ...anyCond.params]);
    const grow = (cs: Cand[]) => {
      for (const c of cs) {
        if (!existingIds.has(c.id) && !existingGks.has(c.gk) && !partialById.has(c.id)) {
          partialById.set(c.id, c);
        }
      }
    };
    const branches: Frag[] = [];
    if (live.length && live.length < all.length) branches.push(textCond(rp, live, 'all'));
    if (live.length >= 3) for (const u of live.slice(0, 8)) branches.push(textCond(rp, live.filter((x) => x !== u), 'all'));
    if (branches.length) grow(await retrieve(branches, Kp, false));
    if (live.length && (ordered.length + partialById.size) < need && !timedOut) grow(await retrieve(live.map((u) => textCond(rp, [u], 'all')), Kp, false));
    if (partialById.size > 0) {
      const partialRanked = rankRows(plan, [...partialById.values()], Date.now(), idf);
      const partialOrdered = sortPool(partialRanked.map((r) => r.row)).filter((c) => !existingIds.has(c.id) && !existingGks.has(c.gk));
      ordered = [...ordered, ...partialOrdered];
    }
  }

  const full = ordered.filter((c) => isFull(scoreCand(plan, c))).length;
  const mode = ordered.length === 0 ? 'none' : full === 0 ? 'partial' : 'all';
  const page = ordered.slice(offset, offset + limit + 1);

  // The card columns, for the page's rows only.
  const excerptCols = includeExcerpt
    ? `LEFT(COALESCE(m.cleaned_description, m.raw_description), ${EXCERPT_CHARS}) AS excerpt, m.structured_metadata`
    : `${CARD_META} AS structured_metadata`;
  const cards = page.length ? (await DB.read(`
    SELECT m.id, m.group_id, m.company, m.title, m.location, m.workplace_type, m.country_code, m.employment_type,
           COALESCE(m.apply_url, m.url) AS url, COALESCE(m.posted_at, m.created_at) AS posted_at, ${JOB_FLAG_COLUMNS('m.')}, ${excerptCols}
    FROM jobs m WHERE m.id = ANY(?::uuid[])`).bind(page.map((c) => c.id)).all()).results : [];
  const cardById = new Map(cards.map((r: any) => [r.id, r]));
  const rows = await withGroupInfo(page.map((c) => cardById.get(c.id)).filter(Boolean) as any[], pref);

  // The count comes from the same WHERE as the list: every word while the list is the full matches, any word when it holds partial ones.
  let counted: { total?: number; n?: number } | null = null;
  if (offset === 0) {
    if (mode === 'partial' && countAny) counted = await countAny;
    else if (mode === 'none') counted = { total: 0, n: 0 };
    else if (step2Ran && countFull2) counted = await countFull2;
    else counted = await countFull1;
  }
  const totalCapped = Boolean(counted && Number(counted.n) > COUNT_CAP);

  // Divider marker: 0-based index of the first step-2 row in rows (omitted when no step-2 rows).
  const step2IdSet = new Set(step2Ordered.map((c) => c.id));
  const descFrom = rows.findIndex((r) => step2IdSet.has(r.id));

  const meta: SearchMeta = {
    mode, expanded: plan.expanded, terms: df ? plan.units.map((term, i) => ({ term, jobs: Math.min(df![i], COUNT_CAP), ...(df![i] > COUNT_CAP ? { capped: true as const } : {}) })) : [],
    suggestions: mode === 'none' || mode === 'partial' ? suggestions(plan, df ?? plan.units.map(() => 0)) : [],
    ...(mode === 'partial' ? { full_matches: full } : {}),
    ...(timedOut || degraded ? { partial: true as const } : {}),
    ...(descFrom >= 0 ? { description_from: descFrom } : {}),
  };
  return { rows, total: counted ? (totalCapped ? COUNT_CAP : Number(counted.total ?? 0)) : null, ...(totalCapped ? { totalCapped } : {}), search: meta };
}

async function searchJobRowsUncached(search: JobSearch): Promise<SearchResult> {
  const { qTerms, softTerms = [], includeExcerpt = false, sort, limit, offset, pref = {}, countries } = search;
  const plan = buildPlan(qTerms, softTerms);
  const filter = jobFilter(search, plan.units.length > 0);
  if (plan.units.length > 0) return rankedSearch(search, plan, filter);
  const { where, params } = filter;

  // No words: the feed order (newest, or employers interleaved), count and list from the same WHERE.
  const excerptCols = includeExcerpt
    ? `LEFT(COALESCE(m.cleaned_description, m.raw_description), ${EXCERPT_CHARS}) AS excerpt, m.structured_metadata`
    : `${CARD_META} AS structured_metadata`;
  // "diverse" interleaves employers (PER_COMPANY_ROUND per company per round, newest first) so one large
  // employer's backlog cannot fill the first pages; within one company it is the same as "recent".
  const order = sort === 'diverse' ? `(company_rank - 1) / ${PER_COMPANY_ROUND}, ` : '';
  // One result per group: the newest matching member represents it (DISTINCT ON over the filtered set), then
  // the employer interleaving ranks groups, not postings. A posting without group_id is its own group.
  const memberOrder = `COALESCE(posted_at, created_at) DESC NULLS LAST, id`;
  // Only what ranking needs goes through the sort and the window, over every match; the columns a card shows are read
  // for the page's rows at the end.
  const pageOrder = `${order}posted_at DESC NULLS LAST, created_at DESC, id`;
  const sql = `
    WITH matched AS (
      SELECT id, ${GROUP_KEY()} AS gk, company, COALESCE(posted_at, created_at) AS posted_at, created_at
      FROM jobs
      WHERE ${where}
    ), ${rankedCtes(memberOrder)}, page AS (
      SELECT * FROM ranked ORDER BY ${pageOrder} LIMIT ? OFFSET ?
    )
    SELECT m.id, m.group_id, m.company, m.title, m.location, m.workplace_type, m.country_code, m.employment_type,
           COALESCE(m.apply_url, m.url) AS url, page.posted_at, ${JOB_FLAG_COLUMNS('m.')}, ${excerptCols}
    FROM page JOIN jobs m ON m.id = page.id
    ORDER BY ${pageOrder.replace(/\b(posted_at|created_at|id|relevance|company_rank)\b/g, 'page.$1')}
  `;

  // A precomputed ranked list (feedSnapshots.ts) answers the broad default-order feeds with a 51-row key range; any other
  // search, a stale or missing snapshot, or an error runs the live query below.
  const snapKey = search.mustSkills?.length ? null : snapKeyFor({ ...search, countries });
  const fromSnapshot = async (): Promise<any[] | null> => {
    if (!snapKey || !(await snapshotFresh(snapKey))) return null;
    try {
      const r = await DB.read(`
        SELECT m.id, m.group_id, m.company, m.title, m.location, m.workplace_type, m.country_code, m.employment_type,
               COALESCE(m.apply_url, m.url) AS url, s.posted_at, ${JOB_FLAG_COLUMNS('m.')}, ${excerptCols}
        FROM feed_snapshot_rows s JOIN jobs m ON m.id = s.job_id
        WHERE s.key = ? AND s.pos >= ? AND s.pos <= ? AND m.status = 'active' AND m.is_flagged = false AND m.hidden_reason IS NULL
        ORDER BY s.pos`).bind(snapKey, offset, offset + limit).all();
      return withGroupInfo(r.results as any[], pref);
    } catch { return null; }
  };
  // The total is group-exact up to COUNT_CAP rows, then a lower bound.
  const [found, counted] = await Promise.all([
    fromSnapshot().then((rows) => rows ?? DB.read(sql).bind(...params, limit + 1, offset).all().then((r) => withGroupInfo(r.results as any[], pref))),
    // Only computed for the first page; later pages reuse the client's copy.
    offset === 0 ? countWhere(where, params) : Promise.resolve(null),
  ]);
  // No count within budget: the page is returned without a total rather than held (or failed) for it.
  const c = counted ?? undefined;
  const totalCapped = Boolean(c && Number(c.n) > COUNT_CAP);
  return { rows: dedupeRows(found, (r: any) => Date.parse(r.posted_at) || 0), total: c ? (totalCapped ? COUNT_CAP : Number(c.total ?? 0)) : null, ...(totalCapped ? { totalCapped } : {}) };
}

/**
 * GET /v1/jobs
 * Search and feeds across active jobs. At most 20 per page unfiltered (50 filtered); offset + limit at most
 * MAX_SEARCH_DEPTH unfiltered, BROAD_SEARCH_DEPTH with only broad filters, FILTERED_SEARCH_DEPTH with a narrowing
 * one. No filters: pages of the default feed (GET /v1/jobs/default), not counted. A search is capped per tier
 * (resultCaps in src/quota.ts): past the cap it returns no more rows and `capped: true, cap, reason`. Signed in, every
 * row served counts against the account's daily rows; signed out, every search counts against the address's daily
 * searches. Signed-in accounts are also limited to USER_BUDGETS.search a minute.
 */
app.get('/v1/jobs', { preValidation: [(app as any).authenticate] }, async (request, reply) => {
  trackRead(request, 'list');
  const query = (request.query ?? {}) as Record<string, unknown>;
  const rawQ = typeof query.q === 'string' ? query.q : '';
  // nl=<text>: the natural-language parser (src/search/nlquery.ts). Its filters apply where the jobs table has a column
  // for them and explicit parameters win; the leftover words join the keyword terms.
  const nlText = typeof query.nl === 'string' ? query.nl.trim().slice(0, 300) : '';
  const nl = nlText ? parseQuery(nlText) : null;
  // Filters set as plain params (what the web's filter bar sends) are the same filters: explicit wins over the parsed ones.
  const explicitFilters = filtersFromParams(query);
  const nlf: NlFilters = { ...(nl?.filters ?? {}), ...explicitFilters };
  // Typed words are never filters: comma parts are alternatives scored together (rank.ts), and the words the parser
  // pulled out of `nl=` (its leftover text, its skills) and the legacy `skills=` param are scored the same way.
  const splitTerms = (v: string) => v.split(',').map((term) => sanitizeText(term)).filter((term) => term.length > 0);
  const qTerms = splitTerms(rawQ).slice(0, 5); // cap at 5 terms to prevent query explosion
  const softTerms = [...splitTerms(nl?.text ?? ''), ...(nlf.skills ?? []), ...splitTerms(typeof query.skills === 'string' ? query.skills : '')].slice(0, 8);
  // must_skills=a,b: the only way to require skills (jobs.skills holds lower-cased names).
  const mustSkills = splitTerms(typeof query.must_skills === 'string' ? query.must_skills : '').map((t) => t.toLowerCase()).slice(0, 10);
  const hasText = qTerms.length + softTerms.length > 0;
  const company = sanitizeText(query.company);
  const workplaceType = (sanitizeText(query.workplace_type).toLowerCase() || nlf.workplace) ?? '';
  // country=IN,US or country=IN&country=US: any of them (at most 10).
  const countryParam = query.country ?? query.country_code;
  const explicitCountries = [...new Set((Array.isArray(countryParam) ? countryParam : [countryParam])
    .flatMap((v) => sanitizeText(v).toUpperCase().split(','))
    .map((c) => c.trim())
    .filter(Boolean))];
  const countries = explicitCountries.length ? explicitCountries : nlf.country ? [nlf.country] : [];
  const country = countries.join(',');
  const rawLocation = sanitizeText(query.location);
  const atsProvider = sanitizeText(query.ats_provider).toLowerCase();
  const postedWithinDays = parseInt(String(query.posted_within_days ?? ''), 10);
  // Title words to leave out, e.g. "Junior, Intern". Search has no negation, so this is its own parameter.
  const excludeTerms = (typeof query.exclude === 'string' ? query.exclude : '')
    .split(',')
    .map((term) => sanitizeText(term))
    .filter((term) => term.length >= 2)
    .slice(0, 10);
  const includeExcerpt = String(query.include ?? '').split(',').includes('excerpt');
  // include_hidden=1: also the jobs the seeder hid (hidden_reason). anywhere=1: no implied country (profile, IP).
  const includeHidden = flagParam(query.include_hidden);
  const anywhere = flagParam(query.anywhere);
  // An explicit sort wins; a keyword search with none is ordered by relevance.
  const sortParam = String(query.sort ?? '');
  const sort = sortParam === 'recent' || sortParam === 'diverse' ? sortParam : hasText ? 'relevance' : 'diverse';
  // Signed in with a profile and no explicit sort (or sort=match): ordered by the score the UI shows, see rankByShownScore.
  // A keyword search keeps its relevance order unless sort=match asks for this one.
  const wantsMatch = sortParam === 'match' || (sortParam === '' && !hasText);

  if (countries.length > 10 || countries.some((c) => !/^[A-Z]{2}$/.test(c))) {
    return reply.status(400).send({ error: 'Invalid country (expected two-letter ISO 3166-1 codes, e.g. IN or IN,US)' });
  }

  const isIndia = countries.includes('IN') || (!country && (/\bindia\b/i.test(rawLocation) || rawLocation.toUpperCase() === 'IN'));
  const hasWorkplaceType = VALID_WORKPLACE_TYPES.has(workplaceType);
  const hasPostedWithin = Number.isInteger(postedWithinDays) && postedWithinDays >= 1;

  // City: the first part of `location` ("Pune, India" -> "Pune"). A bare "India"/"IN" is a country (isIndia).
  const city = rawLocation.split(',')[0].trim();
  const hasCity = city.length > 0 && !/^(india|in)$/i.test(city);

  // `include`, `match` and `sort` only shape results; they do not make a query "filtered". `exclude` does narrow, but is broad (not a "narrowed" search).
  // A one- or two-letter company substring matches most employers, so it only counts as a broad filter.
  const narrowed = hasText || mustSkills.length > 0 || company.length >= 3 || hasCity;
  const hasFilter = narrowed || Boolean(company || hasWorkplaceType || mustSkills.length || country || rawLocation || atsProvider || hasPostedWithin || nl || excludeTerms.length > 0 || Object.keys(explicitFilters).length);

  // No country asked for (and no location, which says where): the user's saved country, else the visitor's (CF-IPCountry).
  // It narrows the results but is not a filter for quota and depth purposes, so the unfiltered feed stays unfiltered.
  let impliedCountry: string | null = null, countrySource: 'request' | 'profile' | 'ip' | null = country ? 'request' : null;
  if (!country && !rawLocation && !nlf.cities?.length && !anywhere) {
    // Read-only session lookup (as principalFor), one query to the saved profile country.
    const token = readCookie(request, SESSION_COOKIE);
    const saved = token
      ? (await DB.prepare(
          `SELECT up.profile->>'country' AS c FROM sessions s JOIN user_profiles up ON up.user_id = s.user_id
           WHERE s.id = ? AND s.expires_at > NOW()`
        ).bind(sha256(token)).first<{ c: string | null }>())?.c
      : null;
    if (saved && /^[A-Za-z]{2}$/.test(saved)) { impliedCountry = saved.toUpperCase(); countrySource = 'profile'; }
    else if ((impliedCountry = ipCountry(request))) countrySource = 'ip';
  }
  // location=India (no country) has always meant country IN.
  const effectiveCountries = country ? countries : isIndia ? ['IN'] : impliedCountry ? [impliedCountry] : [];
  if (!country && isIndia) countrySource = 'request';
  const countryFields = { country: effectiveCountries.join(',') || null, country_source: countrySource };
  const nlFields = nl ? { parsed: { text: nl.text, filters: nlf, explain: nl.explain, ignored: NL_NOOP.filter((k) => (nlf as any)[k] !== undefined) } } : {};
  // A response that depends on who asked must not sit in a shared cache.
  const cacheFor = (principal: Awaited<ReturnType<typeof principalFor>>) =>
    impliedCountry ? 'private, max-age=300' : cacheControlFor(principal);

  const pageMax = hasFilter ? FILTERED_PAGE_SIZE : 20;
  const depthMax = narrowed ? FILTERED_SEARCH_DEPTH : hasFilter ? BROAD_SEARCH_DEPTH : MAX_SEARCH_DEPTH;
  const limitParam = parseInt(String(query.limit ?? '20'), 10);
  const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 20, 1), pageMax);
  const offset = Math.max(parseInt(String(query.offset ?? '0'), 10) || 0, 0);

  if (offset + limit > depthMax) {
    return reply.status(400).send({
      error: `Search depth limit reached (maximum ${depthMax} results). Please refine your filter criteria.`,
    });
  }

  // The default feed is the same for everyone: served from one cached list, never counted.
  if (!hasFilter) {
    const all = await defaultFeed(impliedCountry, includeHidden);
    reply.header('Cache-Control', impliedCountry ? 'private, max-age=300' : DEFAULT_FEED_CACHE);
    return reply.send({ success: true, jobs: forList(all.slice(offset, offset + limit)), limit, offset, has_more: offset + limit < all.length, ...countryFields });
  }

  const principal = await principalFor(request);
  if (await userRateLimited(reply, principal, USER_BUDGETS.search)) return reply;
  // Signed-out visitors: 20 searches a minute per address (people type slower; scrapers do not).
  if (principal?.tier === 'anon' && !(await withinBudget(request, BUDGETS.anonSearch))) {
    return reply.status(429).header('Retry-After', 60).send({ error: 'Too many searches in a minute. Wait a moment, or sign in.', code: 'rate_limited', reason: 'sign_in' });
  }
  const charged = principal;
  if (await quotaExhausted(charged, request.log)) return quotaReached(reply, charged!);

  // How far this caller may page into one search. Past it: no more rows, and the flag that says why.
  const cap = principal?.tier ? resultCaps[principal.tier] : null;
  const capFields = (capped: boolean) => (principal?.tier && cap !== null ? { capped, cap, reason: CAP_REASON[principal.tier] } : {});
  const pageLimit = cap === null ? limit : Math.max(0, Math.min(limit, cap - offset));
  if (pageLimit === 0) {
    reply.header('Cache-Control', cacheFor(principal));
    return reply.send({ success: true, jobs: [], limit, offset, has_more: false, ...capFields(true), ...countryFields, ...nlFields });
  }

  // Ranked within the newest MATCH_POOL (interleaved by employer) of the search, not the whole table: one bounded query, then one
  // estimate query for those ids. ponytail: deeper than MATCH_POOL results are not offered in this order; raise it if that shows.
  const profile = wantsMatch && principal?.userId ? await getProfile(principal.userId) : null;
  const poolMode = Boolean(profile);
  const searchLimit = poolMode ? MATCH_POOL : pageLimit;
  const pref = { locRe: hasCity ? locationPattern(city) : null, countries: countries.length ? countries : isIndia ? ['IN'] : null };
  const search = () => searchJobRows({
    qTerms, softTerms, mustSkills, company, excludeTerms, workplaceType: hasWorkplaceType ? workplaceType : undefined, countries: effectiveCountries,
    nlf, city: hasCity ? city : undefined, atsProvider, postedWithinDays: hasPostedWithin ? postedWithinDays : undefined,
    includeExcerpt, includeHidden, sort: poolMode ? 'diverse' : sort, limit: searchLimit, offset: poolMode ? 0 : offset, pref,
  });
  const countryOnly = (offset === 0 || poolMode) && Boolean(country) && !nl && !hasText && !mustSkills.length && !company && !hasWorkplaceType &&
    !rawLocation && !atsProvider && !hasPostedWithin && excludeTerms.length === 0 && !Object.keys(explicitFilters).length;
  const found = countryOnly
    ? await warmCached(`country:${country}:${searchLimit}:${poolMode ? 'pool' : sort}:${includeExcerpt}:${includeHidden}`, FEED_CACHE_MS, search)
    : await search();
  const { total: counted, totalCapped, search: searchMeta } = found;
  const candidates = poolMode
    ? (await rankByShownScore(principal!.userId!, profile!, found.rows.slice(0, MATCH_POOL))).slice(offset, offset + pageLimit + 1)
    : found.rows;
  const more = candidates.length > pageLimit;
  const capped = cap !== null && more && offset + pageLimit >= cap;
  const hasMore = more && !capped && offset + pageLimit < depthMax;
  const toReturn = candidates.slice(0, pageLimit);
  // Signed out, one search; signed in, the rows served.
  await chargeQuota(charged, toReturn.length, request.log);
  const total = counted ?? undefined;

  // Searches repeat a lot (same defaults, same pages). Five minutes at the edge and in the browser absorbs that; the
  // index itself only changes hourly. Set only after the query succeeded, so errors are never cached. A signed-in
  // search is counted against the account, so it stays out of shared caches.
  reply.header('Cache-Control', cacheFor(principal));
  return reply.send({
    success: true,
    ...countryFields,
    ...nlFields,
    jobs: forList(toReturn),
    limit,
    offset,
    has_more: hasMore,
    ...(searchMeta ? { search: searchMeta } : {}),
    ...capFields(capped),
    ...(total !== undefined ? { total, ...(totalCapped ? { total_capped: true } : {}), max_depth: cap === null ? depthMax : Math.min(depthMax, cap) } : {}),
  });
});

/**
 * GET /v1/jobs/:id
 * Retrieve full details for a single job posting by UUID or 64-char fingerprint,
 * including full cleaned markdown JD and validated AI structured metadata. Counts one row, except a posting opened
 * from the caller's own matches (`?from=matches`, checked against user_job_scores). Signed-in accounts are limited
 * to USER_BUDGETS.detail a minute.
 */
app.get('/v1/jobs/:id', { preValidation: [(app as any).authenticate] }, async (request, reply) => {
  trackRead(request, 'detail');
  const idParam = (request.params as any)?.id?.trim();
  if (!idParam) {
    return reply.status(400).send({ error: 'Missing job id' });
  }

  const isFingerprint = /^[0-9a-f]{64}$/i.test(idParam);
  if (!isValidUuid(idParam) && !isFingerprint) {
    return reply.status(400).send({ error: 'Invalid job id format (expected UUID or 64-char fingerprint)' });
  }
  // One row against the same daily quota as search: otherwise the detail route is the cheap way to copy the index.
  const principal = await principalFor(request);
  if (await userRateLimited(reply, principal, USER_BUDGETS.detail)) return reply;
  // A posting the account's matches already list is the account's own; opening it again copies nothing new.
  const fromMatches = (request.query as Record<string, unknown> | undefined)?.from === 'matches' && Boolean(principal?.userId) &&
    !isFingerprint && Boolean(await DB.prepare('SELECT 1 FROM user_job_scores WHERE user_id = ? AND job_id = ?').bind(principal!.userId, idParam).first());
  const charged = fromMatches ? null : principal;
  if (await quotaExhausted(charged, request.log)) return quotaReached(reply, charged!);

  let job: any = null;
  if (!isFingerprint) {
    job = await DB.read(`
      SELECT id, company, title, location, workplace_type, country_code, employment_type,
             COALESCE(apply_url, url) AS url,
             COALESCE(posted_at, created_at) AS posted_at,
             COALESCE(cleaned_description, raw_description, '') AS description,
             structured_metadata, group_id, ${JOB_FLAG_COLUMNS()}
      FROM jobs
      WHERE id = ? AND is_flagged = false AND status = 'active'
    `).bind(idParam).first();
  } else {
    job = await DB.read(`
      SELECT id, company, title, location, workplace_type, country_code, employment_type,
             COALESCE(apply_url, url) AS url,
             COALESCE(posted_at, created_at) AS posted_at,
             COALESCE(cleaned_description, raw_description, '') AS description,
             structured_metadata, group_id, ${JOB_FLAG_COLUMNS()}
      FROM jobs
      WHERE job_fingerprint = ? AND is_flagged = false AND status = 'active'
    `).bind(idParam.toLowerCase()).first();
  }

  if (!job) {
    return reply.status(404).send({ error: 'Job not found or no longer active' });
  }
  await chargeQuota(charged, 1, request.log);

  // The other postings of the same job (one per location): active members, each with its own apply link.
  const { group_id: groupId, ...card } = job;
  const members = groupId
    ? (await readPool.query(
        `SELECT id, location, country_code, COALESCE(apply_url, url) AS url, COALESCE(posted_at, created_at) AS posted_at
         FROM jobs WHERE group_id = $1 AND status = 'active' AND is_flagged = false
         ORDER BY location NULLS LAST, id LIMIT ${MAX_GROUP_MEMBERS}`, [groupId])).rows
    : [{ id: card.id, location: card.location, country_code: card.country_code, url: card.url, posted_at: card.posted_at }];
  const counts = groupId
    ? (await readPool.query(`SELECT count(*)::int AS n, count(DISTINCT location)::int AS places FROM jobs WHERE group_id = $1 AND status = 'active' AND is_flagged = false`, [groupId])).rows[0]
    : { n: 1, places: 1 };
  const groupSize = counts.n;

  const signals = listingSignals(card);
  // Pipeline bookkeeping (token counts, model names, rule traces) is no use to a reader and tells a scraper how the data is made.
  const INTERNAL_META = ['_tokens', '_slot_used', '_elapsed_sec', 'enrich_model', 'enriched_at', 'schema_version', 'flags', 'rules'];
  const publicMeta = card.structured_metadata && typeof card.structured_metadata === 'object'
    ? Object.fromEntries(Object.entries(card.structured_metadata).filter(([k]) => !INTERNAL_META.includes(k)))
    : card.structured_metadata;
  const publicCard = { ...card, structured_metadata: publicMeta };
  const cardWithSignals = signals.length > 0 ? { ...publicCard, signals } : publicCard;

  // Only a found job is cacheable. A job hidden by reports can therefore
  // still be served from a browser or edge cache for up to five minutes.
  reply.header('Cache-Control', cacheControlFor(principal));
  return reply.send({
    success: true,
    job: { ...cardWithSignals, group_size: groupSize, group_places: Math.max(counts.places, 1), group: members },
  });
});

/**
 * GET /v1/companies
 * Every company with at least one active job, largest first, with totals for
 * the whole index. `q` narrows by name. The list comes from one aggregate
 * query whose result is kept for COMPANIES_CACHE_MS, so this route costs the
 * database one query per five minutes however often it is called.
 */
type CompanyIndex = { companies: { name: string; job_count: number; visible_count: number }[]; activeJobs: number };

/** Drops the cached lists. Used by the tests; otherwise src/warm.ts refreshes them in the background. */
export function resetCompanyIndex(): void {
  resetWarm();
}

const COMPANY_SLUG = `trim(both '-' from regexp_replace(company_key(company), '[^a-z0-9]+', '-', 'g'))`;

export function loadCompanyIndex(): Promise<CompanyIndex> {
  // The same employer appears with varying case, spacing and punctuation; they are one
  // company, grouped by canonical slug (same definition as landing/stats count) under its most common spelling.
  // COLLATE "C" breaks a tie the same way under any server locale
  // (postgres:16-alpine's musl and pgvector/pgvector:pg16's glibc sort case differently): the capitalised spelling.
  // Only active, visible jobs (hidden_reason IS NULL) are counted so /v1/companies and landing/stats agree.
  return warmCached('companies', COMPANIES_CACHE_MS, () => timed('companies_db', () => DB.read(
    `SELECT company_base(mode() WITHIN GROUP (ORDER BY TRIM(company) COLLATE "C")) AS name,
            COUNT(*)::int AS job_count,
            COUNT(*)::int AS visible_count
     FROM jobs
     WHERE is_flagged = false AND status = 'active' AND hidden_reason IS NULL
     GROUP BY ${COMPANY_SLUG}
     HAVING ${COMPANY_SLUG} <> ''
     ORDER BY job_count DESC, name`
  )
    .allSlow<{ name: string; job_count: number; visible_count: number }>(60_000) // ~10 s on the Pi: over the pool's limit, so it never cached
    .then(({ results }) => ({ companies: results, activeJobs: results.reduce((sum, c) => sum + c.job_count, 0) }))), true);
}

app.get('/v1/companies', { preValidation: [(app as any).authenticate] }, async (request, reply) => {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const q = sanitizeText(query.q).slice(0, 100).toLowerCase();
  const limitParam = parseInt(String(query.limit ?? COMPANIES_PAGE_SIZE), 10);
  const limit = Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : COMPANIES_PAGE_SIZE, 1), COMPANIES_PAGE_SIZE);
  const offset = Math.max(parseInt(String(query.offset ?? '0'), 10) || 0, 0);

  const index = await loadCompanyIndex();
  const matching = q ? index.companies.filter((c) => c.name.toLowerCase().includes(q)) : index.companies;

  reply.header('Cache-Control', 'public, max-age=300');
  return reply.send({
    success: true,
    totals: { companies: index.companies.length, active_jobs: index.activeJobs },
    companies: matching.slice(offset, offset + limit).map(({ name, job_count }) => ({ name, job_count })),
    total: matching.length,
    limit,
    offset,
    has_more: offset + limit < matching.length,
  });
});

/**
 * GET /v1/countries
 * Every ISO 3166-1 alpha-2 country with active jobs, its display name and how
 * many, by name. Frontends build their country filter from it.
 */
const COUNTRIES_CACHE_MS = 10 * 60_000;
const regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });

// Counting is what the filter shows next to each country ("India (1,873)") and costs nothing over the DISTINCT this
// replaced: the aggregate scans the same rows either way.
function loadCountries(): Promise<{ code: string; count: number }[]> {
  return warmCached('countries', COUNTRIES_CACHE_MS, () => timed('countries_db', async () => (await DB.read(`
      SELECT UPPER(country_code) AS code, COUNT(*)::int AS count
      FROM jobs
      WHERE is_flagged = false AND status = 'active' AND country_code IS NOT NULL AND length(trim(country_code)) = 2
      GROUP BY UPPER(country_code)
    `).all<{ code: string; count: number }>()).results), true);
}

app.get('/v1/countries', { preValidation: [(app as any).authenticate] }, async (request, reply) => {
  const rows = await loadCountries();
  const result = { results: rows };

  const countries = result.results
    .map((row: any) => {
      const code = String(row.code || '').toUpperCase();
      let name = code;
      try {
        name = regionDisplayNames.of(code) || code;
      } catch {
        name = code;
      }
      return { code, name, count: row.count };
    })
    .sort((a: any, b: any) => a.name.localeCompare(b.name));

  reply.header('Cache-Control', 'public, max-age=300'); // as the job routes; a new country shows up within 5 minutes
  return reply.send({
    success: true,
    countries,
  });
});

/**
 * POST /v1/jobs/report
 * Community quality control. Once REPORTS_TO_FLAG_JOB distinct clients have
 * reported a job it is hidden from search and the admins are alerted (see
 * notify.ts); a person then restores it or marks it expired (see
 * docs/DATABASE_QUERIES.md). Reports alone never expire a job.
 */
app.post('/v1/jobs/report', { config: { budget: BUDGETS.report }, preValidation: [(app as any).authenticate] }, async (request, reply) => {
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

  const job = await DB.prepare(
    'SELECT id, company, title, COALESCE(apply_url, url) AS url, is_flagged, uploader_ip_hash, uploader_node_id FROM jobs WHERE id = ?'
  )
    .bind(jobId)
    .first<{
      id: string;
      company: string;
      title: string;
      url: string;
      is_flagged: boolean;
      uploader_ip_hash: string | null;
      uploader_node_id: string | null;
    }>();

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
    const flagResult = await DB.prepare('UPDATE jobs SET is_flagged = true WHERE id = ? AND is_flagged = false')
      .bind(jobId)
      .run();

    // Only the request that actually flipped the flag alerts, so concurrent
    // reports produce exactly one alert. Not awaited: the reporter's response
    // does not wait on Discord/Telegram, and notifyAdmins never rejects.
    if (flagResult.meta.changes > 0) {
      jobFlagged = true;
      const reports = await DB.prepare('SELECT reason, details FROM job_reports WHERE job_id = ? ORDER BY created_at')
        .bind(jobId)
        .all<{ reason: string; details: string | null }>();
      void notifyAdmins(
        [
          `Job hidden after ${reportCount} reports`,
          `${job.title} at ${job.company}`,
          job.url,
          `id: ${job.id}`,
          ...reports.results.map((r) => `- ${r.reason}${r.details ? `: ${r.details}` : ''}`),
        ].join('\n'),
        request.log
      );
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
app.post('/v1/telemetry/heartbeat', { config: { budget: BUDGETS.heartbeat }, preValidation: [(app as any).authenticate] }, async (request, reply) => {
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
 * Ingests anonymous candidate pipeline stage transitions. One row per
 * reporter per job: reporting the same job again updates the earlier report.
 */
app.post('/v1/telemetry/funnel', { config: { budget: BUDGETS.funnel }, preValidation: [(app as any).authenticate] }, async (request, reply) => {
  const body = request.body as any;
  if (!body || typeof body !== 'object') {
    return reply.status(400).send({ error: 'Invalid request body' });
  }

  const jobFingerprint = sanitizeText(body.job_fingerprint).toLowerCase();
  const companySlug = sanitizeText(body.company_slug).toLowerCase();
  const outcome = sanitizeText(body.outcome).toUpperCase();
  const appliedAtStr = body.applied_at;
  const responseAtStr = body.response_at;
  const daysToResponseRaw = body.days_to_response;

  if (!jobFingerprint || !companySlug || !outcome || !appliedAtStr) {
    return reply.status(400).send({ error: 'Missing required fields: job_fingerprint, company_slug, outcome, applied_at' });
  }
  if (!FINGERPRINT_RE.test(jobFingerprint)) {
    return reply.status(400).send({ error: 'Invalid job_fingerprint (expected a 64-character SHA-256 hex string)' });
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
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (reporter_hash, job_fingerprint) DO UPDATE SET
      company_slug = EXCLUDED.company_slug,
      applied_at = EXCLUDED.applied_at,
      response_at = EXCLUDED.response_at,
      outcome = EXCLUDED.outcome,
      days_to_response = EXCLUDED.days_to_response`
  )
    .bind(jobFingerprint, companySlug, appliedAt.toISOString(), responseAt ? responseAt.toISOString() : null, outcome, daysToResponse, reporterHash)
    .run();

  // Update company_intelligence aggregated stats. Nothing is published for a
  // company until MIN_INTELLIGENCE_REPORTERS distinct clients have reported
  // on it: below that, one person would be setting a named company's scores.
  const stats = await DB.prepare(
    `SELECT
      COUNT(*)::int AS total_apps,
      COUNT(DISTINCT reporter_hash)::int AS reporters,
      COUNT(*) FILTER (WHERE outcome = 'INTERVIEW')::int AS interviews,
      COUNT(*) FILTER (WHERE outcome = 'REJECTED')::int AS rejections,
      COUNT(*) FILTER (WHERE outcome = 'GHOSTED')::int AS ghosts,
      (percentile_cont(0.5) WITHIN GROUP (ORDER BY days_to_response))::numeric(5,1) AS median_days
    FROM hiring_telemetry
    WHERE company_slug = ?`
  )
    .bind(companySlug)
    .first<{ total_apps: number; reporters: number; interviews: number; rejections: number; ghosts: number; median_days: number | null }>();

  if (stats && stats.reporters >= MIN_INTELLIGENCE_REPORTERS) {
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
      .bind(companySlug, companySlug, stats.total_apps, stats.interviews, stats.rejections, ghostScore, stats.median_days)
      .run();
  }

  return reply.status(201).send({ success: true, recorded: true });
});

/**
 * GET /v1/intelligence/company/:slug
 * Returns aggregated hiring velocity, ghost scores, and application friction.
 */
app.get('/v1/intelligence/company/:slug', { preValidation: [(app as any).authenticate] }, async (request, reply) => {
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
app.post('/v1/boards/discover', { config: { budget: BUDGETS.discover }, preValidation: [(app as any).authenticate] }, async (request, reply) => {
  const body = request.body as any;
  const rawUrl = sanitizeText(body?.ats_url);
  const provider = sanitizeText(body?.provider).toLowerCase();

  if (!rawUrl || !provider) {
    return reply.status(400).send({ error: 'Missing ats_url or provider' });
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return reply.status(400).send({ error: `ats_url exceeds ${MAX_URL_LENGTH} characters` });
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
  // Something fetches these boards later, so keep out IP literals, localhost and internal names; credentials and odd
  // ports never belong.
  const hostname = parsed.hostname.toLowerCase();
  const allowed = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(hostname) && !/^[\d.]+$/.test(hostname) && !/\.(local|internal|localhost|lan|home)$/.test(hostname)
    && !/(^|\.)(nip\.io|sslip\.io|xip\.io|traefik\.me|localtest\.me|lvh\.me)$/.test(hostname) && parsed.protocol === 'https:'; // wildcard-DNS names resolve to any IP
  if (!allowed || parsed.username || parsed.password || parsed.port) {
    return reply.status(400).send({ error: 'ats_url must be a page on a supported ATS' });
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
    version: config.version,
    status: 'online',
    health: '/health',
  });
});


/**
 * POST /v1/auth/session
 * Validates a Turnstile token and issues a long-lived JWT for the extension.
 */
app.post('/v1/auth/session', { config: { budget: BUDGETS.session } }, async (request, reply) => {
  const body = request.body as any;
  const token = body?.token;
  if (!token) return reply.status(400).send({ error: 'Missing turnstile token' });

  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return reply.status(500).send({ error: 'Turnstile secret not configured on server' });

  const rawIp = getTrustedClientIp(request) || request.socket?.remoteAddress || '127.0.0.1';

  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: secret,
        response: token,
        remoteip: rawIp
      }).toString(),
    });
    
    if (!r.ok) throw new Error(`siteverify ${r.status}`);
    const result = await r.json() as any;
    
    if (!result.success) {
      return reply.status(403).send({ error: 'Invalid turnstile token', codes: result['error-codes'] });
    }
    // A token solved on some other site (the widget's domain list is the only other guard) is not ours. Cloudflare's test
    // secrets report example.com, so local runs skip this.
    if (!/^[123]x0000/.test(secret) && !['careeragent.fyi', 'localhost', '127.0.0.1'].includes(result.hostname)) {
      return reply.status(403).send({ error: 'Invalid turnstile token', codes: ['hostname-mismatch'] });
    }
  } catch (err) {
    app.log.error(err);
    return reply.status(403).send({ error: 'Verification failed' });
  }

  // Token is valid! Issue a JWT for 24 hours, bound to this network
  const jwt = app.jwt.sign({ human: true, ip: hashClientIp(rawIp) }, { expiresIn: '24h' });
  return reply.send({ success: true, session_token: jwt });
});

app.get('/health', async (request, reply) => {
  const [database, readDatabase, cache] = await Promise.allSettled([DB.prepare('SELECT 1').first(), DB.read('SELECT 1').first(), redis.ping()]);
  const databaseOk = database.status === 'fulfilled';
  const readOk = readDatabase.status === 'fulfilled';
  const redisOk = cache.status === 'fulfilled';
  // Redis only backs rate limiting, which fails open, so without it the API
  // is degraded but still serving. 503 only when neither database answers: with just
  // the primary down, reads still work (read-only mode, see the error handler).
  return reply.status(databaseOk || readOk ? 200 : 503).send({
    status: databaseOk && readOk && redisOk ? 'ok' : 'degraded',
    database: databaseOk ? 'ok' : 'unreachable',
    read_database: readOk ? 'ok' : 'unreachable',
    redis: redisOk ? 'ok' : 'unreachable',
    version: config.version,
    commit: config.commit,
  });
});

app.setNotFoundHandler((request, reply) => {
  return reply.status(404).send({ error: 'Not found' });
});

// Postgres "data exception" codes that mean a request carried a value its
// column cannot hold: too long, out of range, malformed, or badly encoded.
// These are the client's mistake, not a server fault.
const PG_BAD_INPUT_CODES = new Set(['22001', '22003', '22007', '22008', '22P02', '22021']);

app.setErrorHandler((error: FastifyError, request, reply) => {
  if (isConnectionError(error)) {
    request.log.error(error);
    logRequestError(request, 503, error, peekUser);
    return reply.status(503).header('Retry-After', '30').header('Cache-Control', 'no-store')
      .send({ error: 'read_only', message: 'Writes are temporarily unavailable, please retry shortly', request_id: request.id });
  }
  // A query that ran out of time (57014): the database is busy, not broken. Same answer as load shedding, so clients retry.
  if (error.code === '57014') {
    request.log.warn({ url: request.url.split('?')[0] }, 'Query timed out');
    logRequestError(request, 503, error, peekUser);
    return reply.status(503).header('Retry-After', '5').header('Cache-Control', 'no-store').send({ error: 'Busy right now, try again in a few seconds', code: 'busy', request_id: request.id });
  }
  const badInput = PG_BAD_INPUT_CODES.has(error.code);
  const statusCode = badInput
    ? 400
    : typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 500;
  if (statusCode >= 500) {
    request.log.error(error);
    logRequestError(request, statusCode, error, peekUser);
  } else {
    request.log.info({ err: error }, 'Request rejected');
  }
  const message = badInput
    ? 'Invalid input: a field is too long, out of range, or malformed'
    : statusCode < 500
      ? error.message
      : 'Internal server error';
  return reply.status(statusCode).send({ error: message, requestId: request.id, ...(statusCode >= 500 ? { request_id: request.id } : {}) });
});

// An error on an idle pooled connection (Postgres restarting, a dropped
// network link) is emitted on the pool itself. With no listener Node treats
// it as an uncaught exception and the process exits.
for (const p of new Set([pool, readPool, bgPool])) p.on('error', (err) => app.log.error({ err }, 'Postgres idle connection error'));
redis.on('error', (err) => app.log.warn({ reason: err.message }, 'Redis connection error'));

// The SEO page carries the whole description (Google wants the page to match its JobPosting) but never the employer's apply link.
const SEO_FULL_CHARS = 20_000;
// Aggregators (structured_metadata.source) whose terms keep their postings out of JobPosting structured data.
const NO_JSONLD_SOURCES = new Set(['himalayas', 'remotive']);

const SEO_WEB = 'https://careeragent.fyi';
const SEO_JOBS = 'https://jobs.careeragent.fyi'; // the crawlable job pages and their sitemaps; same container as the API host

/**
 * The job page. `pub` is the public /j/:id: no x-seo-key and no per-address quota (the edge cache and the load shedder bound
 * it), canonical to itself, and people (not bots) are sent on to the SPA. The /v1/seo path keeps its quota and canonical.
 */
async function seoJobPage(request: FastifyRequest, reply: FastifyReply, pub: boolean) {
  const id = (request.params as any)?.id;
  if (!isValidUuid(id)) {
    return reply.status(400).send({ error: 'Invalid job ID' });
  }
  // The old API-host address moves to the jobs host for good (the canonical there is its own).
  if (pub && request.hostname.split(':')[0] === 'api.careeragent.fyi') return reply.redirect(`${SEO_JOBS}/j/${id}`, 301);
  const principal = pub ? null : seoPrincipalFor(request);
  if (await quotaExhausted(principal, request.log)) return quotaReached(reply, principal!);

  const job = await DB.read(
    `SELECT id, company, title, country_code, posted_at, created_at, last_verified_at, location, cities[1] AS city,
            employment_type, workplace_type, structured_metadata AS metadata, (status = 'active' AND is_flagged = false) AS live,
            source, hidden_reason,
            LEFT(COALESCE(cleaned_description, raw_description, ''), ${SEO_FULL_CHARS}) AS description
     FROM jobs
     WHERE id = ?`
  ).bind(id).first<any>();

  if (!job) {
    return reply.status(404).send({ error: 'Job not found' });
  }
  if (!job.live) {
    // Expired or removed: 410 tells Google to drop it for good. No JSON-LD, and the page must not be indexed.
    reply.header('Cache-Control', 'public, s-maxage=3600');
    return reply.status(410).header('Content-Type', 'text/html; charset=utf-8')
      .send('<!DOCTYPE html><html><head><title>Job no longer available</title><meta name="robots" content="noindex"></head><body><h1>This job is no longer available</h1></body></html>');
  }
  await chargeQuota(principal, 1, request.log);

  const title = sanitizeText(job.title);
  const company = sanitizeText(job.company);
  const desc: string = job.description;
  const jobUrl = `${SEO_WEB}/jobs/${job.id}`;
  const selfUrl = pub ? `${SEO_JOBS}/j/${job.id}` : jobUrl;
  const city = sanitizeText(job.city || String(job.location ?? '').split(',')[0]).slice(0, 80);
  const pageTitle = `${title} at ${company}${city ? ` — ${city}` : ''} | CareerAgent`;
  // A hidden job (staffing, scam, junk, ghost) gets no structured data and asks not to be indexed.

  const jsonLd = jobPostingLd({
    title, company, description: desc, url: jobUrl, posted_at: job.posted_at, created_at: job.created_at,
    last_verified_at: job.last_verified_at, country_code: job.country_code, location: job.location, city,
    employment_type: job.employment_type, workplace_type: job.workplace_type, metadata: job.metadata,
  });
  const withLd = !!jsonLd && !NO_JSONLD_SOURCES.has(job.source) && !job.hidden_reason;

  // Every interpolated value is scraped text: escape it, and keep the JSON-LD
  // from closing its own <script> tag.
  const t = escapeHtml(title);
  const c = escapeHtml(company);
  const ld = JSON.stringify(jsonLd ?? {}).replace(/</g, '\\u003c');
  const pt = escapeHtml(pageTitle);
  const html = `<!DOCTYPE html>
<html>
<head>
  <title>${pt}</title>
  <meta property="og:title" content="${pt}">
  <meta property="og:description" content="${t} job opening at ${c}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${selfUrl}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${pt}">
  <meta name="twitter:description" content="${t} job opening at ${c}">
  <link rel="canonical" href="${selfUrl}">${pub ? `
  <script>if(!/bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|lighthouse|headless/i.test(navigator.userAgent))location.replace(${JSON.stringify(jobUrl)})</script>` : ''}${job.hidden_reason ? '\n  <meta name="robots" content="noindex">' : ''}${withLd ? `
  <script type="application/ld+json">
    ${ld}
  </script>` : ''}
</head>
<body>
  <h1>${t} at ${c}</h1>
  <div style="white-space:pre-wrap">${escapeHtml(desc)}</div>
  <p><a href="${jobUrl}">View on CareerAgent</a></p>
</body>
</html>`;

  reply.header('Cache-Control', 'public, s-maxage=86400');
  reply.header('Content-Type', 'text/html; charset=utf-8');
  return reply.send(html);
}
app.get('/v1/seo/jobs/:id', (request, reply) => seoJobPage(request, reply, false));
app.get('/j/:id', (request, reply) => seoJobPage(request, reply, true));

// Sitemaps. Visible = what the site shows; hidden/flagged/expired jobs never appear. Shards are keyset ranges over id
// (stable order, no OFFSET): the shard start ids are the 1st, 50,001st, ... visible ids, cached for SITEMAP_TTL_MS so the
// index and each shard cost one indexed range scan, not a count of 280k rows. Idea after freehire's sitemap.ts (MIT).
const VISIBLE = `status = 'active' AND is_flagged = false AND hidden_reason IS NULL`;
const SITEMAP_TTL_MS = 6 * 3600_000;
const FRESH_DAYS = 3;
function getShardStarts(): Promise<string[]> {
  return warmCached('sitemap-shards', SITEMAP_TTL_MS, () => timed('sitemap_db', async () => (await DB.read(
    `SELECT id FROM (SELECT id, row_number() OVER (ORDER BY id) AS rn FROM jobs WHERE ${VISIBLE}) t WHERE (rn - 1) % ${SITEMAP_SHARD} = 0 ORDER BY id`
  ).all<any>()).results.map((r: any) => r.id as string)), true);
}
const sendXml = (reply: any, xml: string) => {
  reply.header('Cache-Control', 'public, max-age=3600, s-maxage=43200');
  reply.header('Content-Type', 'application/xml');
  return reply.send(xml);
};

// The index, served by the web app at /sitemap.xml (a sitemap may only list URLs on its own host).
const sitemapIndexHandler = async (request: FastifyRequest, reply: FastifyReply) => {
  const n = (await getShardStarts()).length;
  // The root /sitemap.xml lists API-hosted files (a sitemap may only list URLs on its own host); the old /v1 one keeps the web hosts.
  const pub = request.url.split('?')[0] === '/sitemap.xml';
  const base = pub ? SEO_JOBS : SEO_WEB;
  return sendXml(reply, sitemapIndex([
    ...(pub ? [] : [`${base}/sitemap-static.xml`]), `${base}/sitemap-jobs/fresh.xml`,
    ...Array.from({ length: n }, (_, i) => `${base}/sitemap-jobs/${i}.xml`),
  ]));
};
app.get('/v1/seo/sitemap.xml', sitemapIndexHandler);
app.get('/sitemap.xml', sitemapIndexHandler);

// :name is "fresh.xml" (posted in the last 3 days, newest first) or "<shard>.xml".
const sitemapJobsHandler = async (request: FastifyRequest, reply: FastifyReply) => {
  const pub = !request.url.startsWith('/v1/');
  const name = String((request.params as any)?.name ?? '');
  const lastmod = `COALESCE(last_verified_at, posted_at, created_at)`;
  if (name === 'fresh.xml') {
    const rows = await DB.read(
      `SELECT id, ${lastmod} AS lastmod FROM jobs
       WHERE ${VISIBLE} AND COALESCE(posted_at, created_at) > now() - interval '${FRESH_DAYS} days'
       ORDER BY COALESCE(posted_at, created_at) DESC LIMIT ${SITEMAP_SHARD}`
    ).all<any>();
    return sendXml(reply, urlset(rows.results, pub));
  }
  const m = /^(\d{1,4})\.xml$/.exec(name);
  const starts = await getShardStarts();
  const i = m ? Number(m[1]) : -1;
  if (i < 0 || i >= starts.length) return reply.status(404).send({ error: 'No such sitemap' });
  const end = starts[i + 1];
  const rows = await DB.read(
    `SELECT id, ${lastmod} AS lastmod FROM jobs WHERE ${VISIBLE} AND id >= ?${end ? ' AND id < ?' : ''} ORDER BY id LIMIT ${SITEMAP_SHARD}`
  ).bind(...(end ? [starts[i], end] : [starts[i]])).all<any>();
  return sendXml(reply, urlset(rows.results, pub));
};
app.get('/v1/seo/sitemap-jobs/:name', sitemapJobsHandler);
app.get('/sitemap-jobs/:name', sitemapJobsHandler);

// robots.txt per host: only search engines and link-preview bots are welcome. jobs. serves job pages and
// sitemaps to them; api. (and anything else) is closed to everyone.
const ROBOT_ALLOWED = ['Googlebot', 'Googlebot-Image', 'Google-InspectionTool', 'Bingbot', 'DuckDuckBot', 'Applebot', 'YandexBot', 'facebookexternalhit', 'Twitterbot', 'LinkedInBot', 'Slackbot', 'WhatsApp', 'TelegramBot', 'Discordbot'];
app.get('/robots.txt', async (request, reply) => {
  reply.header('Cache-Control', 'public, max-age=3600').header('Content-Type', 'text/plain; charset=utf-8');
  if (request.hostname.split(':')[0] !== 'jobs.careeragent.fyi') return reply.send('User-agent: *\nDisallow: /\n');
  const bots = ROBOT_ALLOWED.map((b) => `User-agent: ${b}`).join('\n');
  return reply.send(`${bots}\nAllow: /j/\nAllow: /sitemap.xml\nAllow: /sitemap-jobs/\nDisallow: /v1/\n\nUser-agent: *\nDisallow: /\n\nSitemap: ${SEO_JOBS}/sitemap.xml\n`);
});



/**
 * POST /v1/telemetry/autofill
 * Fire-and-forget counts from career-agent-extension after an autofill. Unauthenticated, so only three numbers are
 * logged, never the body.
 */
export function autofillCounts(body: unknown) {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1000 ? (v as number) : null);
  return { success: b.success === true, filled: count(b.filled), total: count(b.total) };
}

app.post('/v1/telemetry/autofill', { config: { budget: BUDGETS.autofill } }, async (request, reply) => {
  request.log.info(autofillCounts(request.body), 'Autofill telemetry');
  return reply.send({ success: true });
});

app.register(saasPlugin);
app.register(statsRoutes);
app.register(citiesRoutes);
app.register(feedSnapshotRoutes);
app.register(logoRoutes);

/** What src/warm.ts loads at boot, one at a time, so the first visitors after a deploy do not pay either. */
export const bootWarm = {
  feed: () => defaultFeed(null),
  feedIndia: () => defaultFeed('IN'),
  companies: loadCompanyIndex,
  countries: loadCountries,
  sitemap: getShardStarts,
};

app.addHook('onClose', async () => {
  await flushEvents();
  await Promise.all([...new Set([pool, readPool])].map((p) => p.end()));
  redis.disconnect();
});

export default app;
