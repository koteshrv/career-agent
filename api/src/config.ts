import dotenv from 'dotenv';
import { applySelfhostEnv } from './selfhost/env';
dotenv.config({ quiet: true });
// SELFHOST=1: fills IP_SALT, JWT_SECRET, FILE_ENC_KEY, ... from the install's own secret (src/selfhost/env.ts).
applySelfhostEnv();

const isProduction = process.env.NODE_ENV === 'production';

// Outside production a development default is fine. In production a missing
// value stops the boot: a silently defaulted secret or connection string is
// far harder to notice than a container that refuses to start.
function required(name: string, devDefault: string): string {
  const value = process.env[name];
  if (value) return value;
  if (isProduction) throw new Error(`Missing required environment variable ${name}`);
  return devDefault;
}

// Public values (the dev default, the .env.example value) mean forgeable reader tokens. Refuse them in production.
const KNOWN_JWT_SECRETS = ['super-secret-jwt-key', 'career-agent-dev-secret-super-long-string-123'];
function checkSecrets(jwt: string, turnstile: string) {
  if (!isProduction) return;
  if (KNOWN_JWT_SECRETS.includes(jwt)) throw new Error('JWT_SECRET is a public example value; set a random one (openssl rand -hex 32)');
  if (jwt.length < 32) console.warn('JWT_SECRET is shorter than 32 characters');
  if (/^[123]x0000/.test(turnstile)) console.warn('TURNSTILE_SECRET is a Cloudflare test secret: every challenge passes');
}

function int(name: string, fallback: number): number {
  const parsed = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  port: int('PORT', 3000),
  databaseUrl: required('DATABASE_URL', 'postgres://postgres:postgres@localhost:5432/career_agent'),
  // Optional read replica (logical-replication subscriber). Unset: reads use the primary.
  readDatabaseUrl: process.env.READ_DATABASE_URL || '',
  redisUrl: required('REDIS_URL', 'redis://localhost:6379'),
  // Keys the HMAC that turns client IPs into the hashes stored in the
  // database. It must be secret: with a known key every stored hash can be
  // reversed by hashing the whole IPv4 space.
  ipSalt: required('IP_SALT', 'dev-only-ip-salt'),
  trustedIpHeader: (process.env.TRUSTED_IP_HEADER || '').toLowerCase(),
  allowedOrigins: (process.env.ALLOWED_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()),
  rateLimitMax: int('RATE_LIMIT_MAX', 300),
  // Signs the Turnstile-backed reader JWT. The dev default is public, so in
  // production a missing value stops the boot rather than minting forgeable
  // tokens: anyone knowing it can read the whole index without a challenge.
  jwtSecret: required('JWT_SECRET', 'career-agent-dev-secret-super-long-string-123'),
  // Shared secret for trusted server-to-server callers (the seeder), sent as
  // x-api-key instead of a reader JWT. Empty disables the API-key path.
  nodeApiKey: process.env.NODE_API_KEY || '',
  // Temporary key for load tests through the public URL (x-api-key). Unset = disabled; set only for the test window.
  shedMax: Number(process.env.SHED_MAX) || 40,
  loadtestApiKey: process.env.LOADTEST_API_KEY || '',
  // Shared secret the Pages Function sends (x-seo-key) with the crawler's own address (x-seo-ip), so /v1/seo/* counts
  // each crawler separately instead of the Worker's one egress address. Empty disables it.
  seoProxyKey: process.env.SEO_PROXY_KEY || '',
  // Shared secret for the cron-only routes (POST /v1/billing/reconcile).
  // Empty leaves them answering 404.
  cronToken: process.env.CRON_TOKEN || '',
  rateLimitWindowSecs: int('RATE_LIMIT_WINDOW_SECS', 60),
  dbPoolMax: int('DB_POOL_MAX', 10),
  dbBgPoolMax: int('DB_BG_POOL_MAX', 2),
  dbReadPoolMax: int('DB_READ_POOL_MAX', 10),
  dbPoolTimeoutMs: int('DB_POOL_TIMEOUT_MS', 10_000),
  dbStatementTimeoutMs: int('DB_STATEMENT_TIMEOUT_MS', 10_000),
  version: process.env.APP_VERSION || process.env.npm_package_version || '1.0.0',
  // Baked into the image at build time (see Dockerfile), so it says which
  // build is running even when APP_VERSION is left at its default.
  commit: (process.env.GIT_COMMIT_HASH || '').slice(0, 7) || 'unknown',

  // SaaS accounts (src/saas). PUBLIC_API_URL builds the OAuth redirect_uri;
  // WEB_APP_URL is where an OAuth flow lands when return_to is not allowed.
  isProduction,
  publicApiUrl: (process.env.PUBLIC_API_URL || `http://localhost:${int('PORT', 3000)}`).replace(/\/+$/, ''),
  webAppUrl: (process.env.WEB_APP_URL || 'https://careeragent.fyi').replace(/\/+$/, ''),
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProduction,
  cookieSameSite: process.env.COOKIE_SAMESITE || 'Lax',
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  githubClientId: process.env.GITHUB_CLIENT_ID || '',
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET || '',
  emailProvider: process.env.EMAIL_PROVIDER || 'log',
  resendApiKey: process.env.RESEND_API_KEY || '',
  brevoApiKey: process.env.BREVO_API_KEY || '',
  // Welcome / win-back mail (Brevo, authenticated subdomain). Sign-in codes stay on EMAIL_FROM / Resend.
  mailFrom: process.env.MAIL_FROM || 'hello@updates.careeragent.fyi',
  emailFrom: process.env.EMAIL_FROM || 'CareerAgent <notifications@careeragent.fyi>',
  // Every email the API sends answers to this, so a reply reaches a person. Empty sends none.
  emailReplyTo: process.env.EMAIL_REPLY_TO ?? 'support@careeragent.fyi',
  // Circuit breaker on the mail provider's quota (Resend free tier: 100/day).
  emailDailyLimit: int('EMAIL_DAILY_LIMIT', 100),
  // Two paid plans: plus and pro. The renewing subscription's price in rupees (the one-time pass is priced by
  // src/saas/pricing.ts). The whole amount charged: no GST (CareerAgent is not GST-registered).
  priceInrPlusMonthly: int('PRICE_INR_PLUS_MONTHLY', 199),
  priceInrProMonthly: int('PRICE_INR_PRO_MONTHLY', int('PRICE_INR_BASIC_MONTHLY', 299)),
  // Meilisearch (replaces Postgres free-text search)
  meiliUrl: process.env.MEILI_URL || '',
  meiliKey: process.env.MEILI_KEY || '',
  meiliIndex: process.env.MEILI_INDEX || 'jobs',
};

checkSecrets(config.jwtSecret, process.env.TURNSTILE_SECRET || '');
