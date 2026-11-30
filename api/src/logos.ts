import crypto from 'crypto';
import dns from 'dns';
import net from 'net';
import type { FastifyInstance } from 'fastify';
import { DB, pool } from './db';
import { companyKey } from './companyName';
import {
  LOGO_FETCH_MAX_BYTES,
  hasSharp,
  candidateScore,
  isGoodEnough,
  isLowRes,
  isSquareish,
  maxDeclaredSize,
  normalizeLogo,
  pickBest,
  type LogoTier,
} from './logoImage';

/**
 * Company logos served publicly by the API: GET /v1/logos/:company.
 * - Normalized company key: companyKey() (src/companyName.ts), so 'Cisco' and 'Cisco (cisco)' share one logo row.
 * - Outbound requests are strictly SSRF-guarded (http(s) only, loopback/private/link-local/carrier IPs blocked,
 *   redirects validated hop-by-hop, 3s timeout, 64KB cap, no cookies).
 * - Outbound fetches are rate/concurrency-limited (max 2 concurrent) to avoid overloading the host.
 * - Results are durably cached in company_logos for 30 days (both positive and negative cache).
 * - Cache-Control: public, max-age 30 days (2592000s), immutable + ETag for Cloudflare caching.
 */

export const MAX_LOGO_BYTES = 64 * 1024; // 64 KB
export const LOGO_CACHE_TTL_S = 30 * 24 * 3600; // 30 days (2,592,000 s)
export const LOGO_CACHE_TTL_MS = LOGO_CACHE_TTL_S * 1000;

let globalFetchOverride: typeof fetch | undefined;
export function setLogoFetchOverride(fn?: typeof fetch) {
  globalFetchOverride = fn;
}

export function decodeHtmlEntities(text: string): string {
  if (!text) return "";
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&amp;/g, "&"); // last: "&amp;lt;" is the text "&lt;", not "<"
}

export const GENERIC_COMPANY_NAMES = new Set([
  "apply",
  "careers",
  "jobs",
  "empleos",
  "nc",
]);

export function isGenericCompanyName(name: string): boolean {
  if (!name) return false;
  const normalized = decodeHtmlEntities(name).replace(/\0/g, "").trim().toLowerCase();
  return GENERIC_COMPANY_NAMES.has(normalized);
}

/**
 * Detects company names that look like tenant IDs, UUIDs, or hex tokens
 * (e.g. standard UUIDs, 12+ char hex with digits, tenant_*, org_* prefixes).
 * These must never get a logo lookup and fall back to letter initials.
 */
export function isTenantIdLike(name: string): boolean {
  if (!name) return false;
  const clean = decodeHtmlEntities(name).replace(/\0/g, "").trim().toLowerCase();
  // Standard UUID (8-4-4-4-12)
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) {
    return true;
  }
  // Prefixed tenant IDs (e.g. tenant_1234abcd, org-5678ef01, etc.)
  if (/^(?:tenant|org|acct|account|sub)[-_][0-9a-f]{6,}$/i.test(clean)) {
    return true;
  }
  // Hex strings: 12+ chars with at least one digit, or 16+ chars pure hex
  if (/^[0-9a-f]{12,}$/i.test(clean) && (/[0-9]/.test(clean) || clean.length >= 16)) {
    return true;
  }
  // Hex separated by hyphens (e.g. 1234abcd-5678ef01)
  if (/^[0-9a-f]{4,}(?:[-_][0-9a-f]{4,})+$/i.test(clean) && /[0-9]/.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Direct image URL overrides for companies where domain heuristics or scraping fail.
 * Verified official direct image URLs for Bajaj Finserv, Larsen & Toubro, Macy's, and Equitas.
 */
export const LOGO_URL_OVERRIDES: Record<string, string> = {
  'bajaj finserv': 'https://upload.wikimedia.org/wikipedia/commons/9/99/Bajaj_Finserv_Logo.svg',
  'bajaj finserv limited': 'https://upload.wikimedia.org/wikipedia/commons/9/99/Bajaj_Finserv_Logo.svg',
  'larsen & toubro': 'https://upload.wikimedia.org/wikipedia/commons/e/e5/L%26T.png',
  'l&t': 'https://upload.wikimedia.org/wikipedia/commons/e/e5/L%26T.png',
  "macy's": 'https://upload.wikimedia.org/wikipedia/commons/a/a2/Macys_logo.svg',
  'macys': 'https://upload.wikimedia.org/wikipedia/commons/a/a2/Macys_logo.svg',
  'equitas': 'https://upload.wikimedia.org/wikipedia/commons/5/55/Equitas-logo.png',
  'equitas small finance bank': 'https://upload.wikimedia.org/wikipedia/commons/5/55/Equitas-logo.png',
};

export async function getLogoUrlOverride(companyKey: string): Promise<string | null> {
  const norm = companyKey.trim().toLowerCase();
  if (LOGO_URL_OVERRIDES[norm]) return LOGO_URL_OVERRIDES[norm];
  try {
    const row = await DB.prepare(
      'SELECT image_url FROM company_logo_overrides WHERE company_key = ?'
    ).bind(norm).first<{ image_url: string }>().catch(() => null);
    if (row?.image_url) return row.image_url;
  } catch {
    // Table may not exist yet
  }
  return null;
}

export const normalizeCompanyKey = (company: string): string =>
  companyKey(decodeHtmlEntities(company.replace(/\0/g, "")));

/**
 * SSRF IP validator. Returns true if the IP is private, loopback, link-local,
 * carrier-grade NAT, multicast, reserved, documentation, or invalid.
 */
export function isPrivateOrBlockedIp(rawIp: string): boolean {
  let ip = rawIp.trim();

  // Normalize IPv4-mapped IPv6 (::ffff:192.168.1.1)
  const mappedIpv4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mappedIpv4) {
    ip = mappedIpv4[1];
  }

  const family = net.isIP(ip);
  if (family === 0) return true;

  if (family === 4) {
    const parts = ip.split('.').map((p) => parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return true;
    const [a, b, c, d] = parts;

    // 0.0.0.0/8 (current network)
    if (a === 0) return true;
    // 10.0.0.0/8 (private)
    if (a === 10) return true;
    // 100.64.0.0/10 (carrier-grade NAT)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (private: 172.16.0.0 - 172.31.255.255)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.0.0.0/24 (IETF protocol assignments)
    if (a === 192 && b === 0 && c === 0) return true;
    // 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 0 && c === 2) return true;
    // 192.168.0.0/16 (private)
    if (a === 192 && b === 168) return true;
    // 198.18.0.0/15 (benchmarking)
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 198.51.100.0/24 (TEST-NET-2)
    if (a === 198 && b === 51 && c === 100) return true;
    // 203.0.113.0/24 (TEST-NET-3)
    if (a === 203 && b === 0 && c === 113) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved) & 255.255.255.255 (broadcast)
    if (a >= 224) return true;

    return false;
  }

  if (family === 6) {
    const lower = ip.toLowerCase();
    // Unspecified
    if (lower === '::' || lower === '0000:0000:0000:0000:0000:0000:0000:0000') return true;
    // Loopback
    if (lower === '::1' || lower === '0000:0000:0000:0000:0000:0000:0001') return true;
    // Unique Local Addresses (fc00::/7 -> fc.. or fd..)
    if (/^f[cd][0-9a-f]{2}:/i.test(lower)) return true;
    // Link-local unicast (fe80::/10 -> fe8., fe9., fea., feb.)
    if (/^fe[89ab][0-9a-f]:/i.test(lower)) return true;
    // Multicast (ff00::/8)
    if (/^ff[0-9a-f]{2}:/i.test(lower)) return true;
    // Discard prefix (100::/64)
    if (/^0100:/i.test(lower)) return true;
    // Documentation prefix (2001:db8::/32)
    if (/^2001:0?db8:/i.test(lower)) return true;

    return false;
  }

  return true;
}

/** Resolves hostname via DNS and ensures all resolved IPs are safe and public. */
export async function assertSafeHost(hostname: string): Promise<void> {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    throw new Error(`Blocked hostname: ${hostname}`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error(`Blocked IP literal: ${hostname}`);
    }
    return;
  }

  const results = await dns.promises.lookup(hostname, { all: true });
  if (!results || results.length === 0) {
    throw new Error(`DNS lookup yielded no records for ${hostname}`);
  }

  for (const record of results) {
    if (isPrivateOrBlockedIp(record.address)) {
      throw new Error(`Blocked resolved IP ${record.address} for ${hostname}`);
    }
  }
}

/** Well-known ATS/job-board/aggregator hostnames whose logos are not company logos. */
export const ATS_AND_AGGREGATOR_DOMAINS = new Set([
  'greenhouse.io',
  'lever.co',
  'myworkdayjobs.com',
  'workday.com',
  'ashbyhq.com',
  'smartrecruiters.com',
  'workable.com',
  'bamboohr.com',
  'recruitee.com',
  'jobvite.com',
  'rippling.com',
  'breezy.hr',
  'jazzhr.com',
  'icims.com',
  'taleo.net',
  'oraclecloud.com',
  'successfactors.com',
  'successfactors.eu',
  'himalayas.app',
  'weworkremotely.com',
  'remotive.com',
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'ziprecruiter.com',
  'monster.com',
  'careeragent.fyi',
  't.me',
  'discord.com',
  'github.com',
  'paylocity.com',
  'ultipro.com',
  'ukg.com',
  'gem.com',
  'join.com',
  'mokahr.com',
  'workatastartup.com',
  'ycombinator.com',
  'pyjamahr.com',
  'kula.ai',
  'comeet.com',
  'careerpuck.com',
  'teamtailor.com',
  'personio.de',
  'personio.com',
  'eightfold.ai',
  'dayforcehiring.com',
  'applytojob.com',
  'paycomonline.net',
  'paycor.com',
  'pinpointhq.com',
  'freshteam.com',
  'keka.com',
  'darwinbox.in',
  'hireology.com',
  'jobscore.com',
  'trakstar.com',
  'zohorecruit.com',
  'adp.com',
  'careers-page.com',
  'recruiterbox.com',
  'hrmdirect.com',
  'applicantpro.com',
  'catsone.com',
  'crelate.com',
  'gohire.io',
  'talentlyft.com',
  'welcometothejungle.com',
  'jobs.ch',
  'stepstone.de',
  'naukri.com',
  'foundit.in',
  'instahyre.com',
  'wellfound.com',
  'angel.co',
  'builtin.com',
  'dice.com',
  'simplyhired.com',
  'careerbuilder.com',
  'lensa.com',
  'jooble.org',
  'adzuna.com',
  'turbohire.co',
]);

export function isAtsOrAggregatorHost(host: string): boolean {
  const h = host.toLowerCase().trim();
  for (const dom of ATS_AND_AGGREGATOR_DOMAINS) {
    if (h === dom || h.endsWith('.' + dom)) return true;
  }
  return false;
}

export function extractDomainFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const hostname = parsed.hostname.toLowerCase().trim();
    if (isAtsOrAggregatorHost(hostname)) return null;
    return hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export interface CandidateDomainInfo {
  domain: string;
  isGuessed: boolean;
  /** Seed/override domain from company_domains: skip the name-similarity guard. */
  trusted?: boolean;
}

export const DOMAIN_OVERRIDES: Record<string, string> = {
  'anthropic': 'anthropic.com',
  'openai': 'openai.com',
  'google': 'google.com',
  'meta': 'meta.com',
  'facebook': 'meta.com',
  'microsoft': 'microsoft.com',
  'apple': 'apple.com',
  'amazon': 'amazon.com',
  'netflix': 'netflix.com',
  'x': 'x.com',
  'twitter': 'x.com',
  'stripe': 'stripe.com',
  'shopify': 'shopify.com',
  'airbnb': 'airbnb.com',
  'uber': 'uber.com',
  'spotify': 'spotify.com',
  'linkedin': 'linkedin.com',
  'github': 'github.com',
  'gitlab': 'gitlab.com',
  'notion': 'notion.so',
  'figma': 'figma.com',
  'databricks': 'databricks.com',
  'snowflake': 'snowflake.com',
  'cloudflare': 'cloudflare.com',
  'vercel': 'vercel.com',
  'hugging face': 'huggingface.co',
  'huggingface': 'huggingface.co',
  'cohere': 'cohere.com',
  'mistral ai': 'mistral.ai',
  'mistral': 'mistral.ai',
  'perplexity': 'perplexity.ai',
  'coinbase': 'coinbase.com',
  'atlassian': 'atlassian.com',
  'salesforce': 'salesforce.com',
  'oracle': 'oracle.com',
  'ibm': 'ibm.com',
  'tcs': 'tcs.com',
  'infosys': 'infosys.com',
  'wipro': 'wipro.com',
  'accenture': 'accenture.com',
  'cognizant': 'cognizant.com',
  'capgemini': 'capgemini.com',
  'deloitte': 'deloitte.com',
  'zoho': 'zoho.com',
  'flipkart': 'flipkart.com',
  'swiggy': 'swiggy.com',
  'razorpay': 'razorpay.com',
  'paytm': 'paytm.com',
  'deepgram': 'deepgram.com',
  'supabase': 'supabase.com',
  'hightouch': 'hightouch.com',
  'arize ai': 'arize.com',
  'parloa': 'parloa.com',
  'glean': 'glean.com',
  'amplemarket': 'amplemarket.com',
  'later': 'later.com',
  'planetscale': 'planetscale.com',
  'sierra': 'sierra.ai',
  'celonis': 'celonis.com',
  'faculty': 'faculty.ai',
  'airtable': 'airtable.com',
  'travelperk': 'travelperk.com',
  'synthesia': 'synthesia.io',
  'intercom': 'intercom.com',
  'langchain': 'langchain.com',
  'hume ai': 'hume.ai',
  'pinecone': 'pinecone.io',
};

export function guessCompanyDomains(name: string): string[] {
  if (!name) return [];
  const decoded = decodeHtmlEntities(name);
  const base = decoded.trim();
  const key = base.toLowerCase();
  if (isGenericCompanyName(key)) return [];
  const candidates: string[] = [];

  if (DOMAIN_OVERRIDES[key]) {
    candidates.push(DOMAIN_OVERRIDES[key]);
  }

  const cleaned = key
    .replace(/\b(inc|llc|ltd|limited|gmbh|co|corp|corporation|sa|ag|plc|technologies|technology|labs|systems)\b/gi, ' ')
    .replace(/[.,&'\u2019/()|]+/g, ' ');

  const slug = cleaned.replace(/\s+/g, '');
  if (slug && !DOMAIN_OVERRIDES[key]) {
    candidates.push(`${slug}.com`);
    candidates.push(`${slug}.ai`);
    candidates.push(`${slug}.io`);
    candidates.push(`${slug}.co`);
  }

  return [...new Set(candidates)];
}

export function cleanCompanyForMatching(name: string): string {
  return decodeHtmlEntities(name)
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|limited|gmbh|co|corp|corporation|sa|ag|plc|technologies|technology|labs|systems)\b/gi, ' ')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function looselyMatchesCompany(companyName: string, titleOrSiteName: string): boolean {
  if (!companyName || !titleOrSiteName) return false;

  const rawTitle = titleOrSiteName.toLowerCase();

  // Reject obvious parked domain / placeholder / for sale pages
  const parkedIndicators = [
    'domain for sale',
    'buy this domain',
    'is parked',
    'domain parked',
    'under construction',
    'godaddy',
    'dan.com',
    'sedo',
    'hugedomains',
    'namecheap',
    'website coming soon',
    'domain is available',
    'parked free',
    'domain name is for sale',
    'buy or lease this domain',
  ];
  if (parkedIndicators.some((p) => rawTitle.includes(p))) {
    return false;
  }

  const cleanCompany = cleanCompanyForMatching(companyName);
  const cleanTitle = rawTitle
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanCompany) {
    const origClean = companyName.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!origClean) return false;
    return new RegExp(`\\b${escapeRegex(origClean)}\\b`, 'i').test(cleanTitle);
  }

  // 1. Direct substring / word match
  if (cleanCompany.length >= 2) {
    if (cleanCompany.length < 4) {
      if (new RegExp(`\\b${escapeRegex(cleanCompany)}\\b`, 'i').test(cleanTitle)) {
        return true;
      }
    } else if (cleanTitle.includes(cleanCompany)) {
      return true;
    }
  }

  // 2. Token overlap: for multi-word companies, check if significant words appear in title
  const companyWords = cleanCompany.split(/\s+/).filter((w) => w.length >= 2);
  if (companyWords.length > 1) {
    const matchedCount = companyWords.filter((w) => {
      if (w.length < 4) {
        return new RegExp(`\\b${escapeRegex(w)}\\b`, 'i').test(cleanTitle);
      }
      return cleanTitle.includes(w);
    }).length;

    if (matchedCount >= Math.ceil(companyWords.length / 2)) {
      return true;
    }
  }

  return false;
}

export function resolveDomainCandidatesDetailed(
  companyKey: string,
  rows: Array<{ apply_url?: string | null; url?: string | null }>,
  seedDomain?: string | string[] | null
): CandidateDomainInfo[] {
  const cleanKey = decodeHtmlEntities(companyKey).replace(/\0/g, "").trim().toLowerCase();
  if (isGenericCompanyName(cleanKey)) {
    return [];
  }
  const result: CandidateDomainInfo[] = [];
  const seen = new Set<string>();

  const add = (dom: string | null | undefined, isGuessed: boolean, trusted = false) => {
    if (!dom) return;
    let clean = dom.toLowerCase().trim();
    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      const extracted = extractDomainFromUrl(clean);
      if (extracted) clean = extracted;
    }
    clean = clean.replace(/^www\./, '').replace(/\/.*$/, '');
    if (clean && !seen.has(clean) && !isAtsOrAggregatorHost(clean)) {
      seen.add(clean);
      result.push({ domain: clean, isGuessed, trusted });
    }
  };

  // 0. Seed / override domain from company_domains table
  if (Array.isArray(seedDomain)) {
    for (const d of seedDomain) add(d, false, true);
  } else if (seedDomain) {
    add(seedDomain, false, true);
  }

  // 1. From job rows (real job-row domains)
  for (const row of rows) {
    if (row.apply_url) add(extractDomainFromUrl(row.apply_url), false);
    if (row.url) add(extractDomainFromUrl(row.url), false);
  }

  // 2. If companyKey itself is a domain (e.g. stripe.com)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(companyKey)) {
    add(companyKey, false);
  }

  // 3. Extra domain candidates from old web heuristic (after real job-row domains)
  const guessed = guessCompanyDomains(companyKey);
  for (const g of guessed) {
    add(g, true);
  }

  return result;
}

export function resolveDomainCandidates(
  companyKey: string,
  rows: Array<{ apply_url?: string | null; url?: string | null }>,
  seedDomain?: string | string[] | null
): string[] {
  return resolveDomainCandidatesDetailed(companyKey, rows, seedDomain).map((c) => c.domain);
}

export class ConcurrencyLimiter {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(public readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  get activeCount() {
    return this.active;
  }

  get queueLength() {
    return this.queue.length;
  }
}

export const logoFetchLimiter = new ConcurrencyLimiter(2);

export function isValidImage(buffer: Buffer, contentType?: string | null, maxBytes = MAX_LOGO_BYTES): boolean {
  if (buffer.length === 0 || buffer.length > maxBytes) return false;
  const ct = (contentType || '').toLowerCase();
  if (ct.startsWith('image/')) return true;

  if (buffer.length >= 4) {
    // ICO
    if (buffer[0] === 0x00 && buffer[1] === 0x00 && (buffer[2] === 0x01 || buffer[2] === 0x02) && buffer[3] === 0x00) return true;
    // PNG
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return true;
    // GIF
    if (buffer.toString('ascii', 0, 3) === 'GIF') return true;
    // JPEG
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
    // WebP
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return true;
    // SVG
    const prefix = buffer.toString('utf8', 0, Math.min(buffer.length, 128)).trim().toLowerCase();
    if (prefix.includes('<svg') || prefix.includes('<?xml')) return true;
  }
  return false;
}

export interface ProcessedImage { contentType: string; bytes: Buffer; width?: number; height?: number; svg?: boolean }

/**
 * Normalise a fetched image to webp (<= 256px, never enlarged; ICO and SVG included). Without sharp only
 * png/jpeg/webp/gif pass through unchanged (never an ICO or SVG, so nothing is ever served as image/x-icon).
 */
export async function processImageBytes(
  rawBuffer: Buffer,
  rawContentType?: string | null,
  maxIn = MAX_LOGO_BYTES
): Promise<ProcessedImage | null> {
  if (!isValidImage(rawBuffer, rawContentType, maxIn)) return null;
  const n = await normalizeLogo(rawBuffer, rawContentType);
  if (n) return n;
  if (hasSharp() || rawBuffer.length > MAX_LOGO_BYTES) return null;
  let ct: string | null = null;
  if (rawBuffer[0] === 0x89 && rawBuffer[1] === 0x50) ct = 'image/png';
  else if (rawBuffer[0] === 0xff && rawBuffer[1] === 0xd8) ct = 'image/jpeg';
  else if (rawBuffer.toString('ascii', 0, 4) === 'RIFF') ct = 'image/webp';
  else if (rawBuffer.toString('ascii', 0, 3) === 'GIF') ct = 'image/gif';
  if (!ct) return null;
  const d = getImageDimensions(rawBuffer);
  return { contentType: ct, bytes: rawBuffer, width: d?.width, height: d?.height };
}

export interface FetchLogoDiagnostic {
  status?: number;
  reason: 'ssrf_blocked' | 'timeout' | 'fetch_failed' | 'http_error' | 'not_image' | 'too_large';
  url: string;
}

export interface FetchLogoOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  assertSafeHost?: (hostname: string) => Promise<void>;
  onDiagnostic?: (diag: FetchLogoDiagnostic) => void;
  accept?: string;
}

/** SSRF-guarded GET returning the raw body (no image processing); the building block of safeFetchUrl and the JSON lookups. */
export async function safeFetchRaw(
  initialUrl: string,
  opts: FetchLogoOptions = {}
): Promise<{ contentType: string; bytes: Buffer } | null> {
  const fetchFn = opts.fetchFn || globalFetchOverride || globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const maxRedirects = opts.maxRedirects ?? 3;
  const maxBytes = opts.maxBytes ?? LOGO_FETCH_MAX_BYTES;

  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }

    try {
      const validator = opts.assertSafeHost || assertSafeHost;
      await validator(parsed.hostname);
    } catch {
      opts.onDiagnostic?.({ reason: 'ssrf_blocked', url: currentUrl });
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          'User-Agent': 'CareerAgent-Logo-Bot/1.0 (+https://careeragent.fyi)',
          'Accept': opts.accept ?? 'image/svg+xml,image/webp,image/png,image/x-icon,image/*,*/*;q=0.8',
        },
        signal: controller.signal,
      });

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        if (!location) return null;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (res.status !== 200) {
        opts.onDiagnostic?.({ status: res.status, reason: 'http_error', url: currentUrl });
        return null;
      }

      const contentLength = res.headers.get('content-length');
      if (contentLength && parseInt(contentLength, 10) > maxBytes) {
        opts.onDiagnostic?.({ status: res.status, reason: 'too_large', url: currentUrl });
        return null;
      }

      const reader = res.body?.getReader();
      let rawBytes: Buffer;
      if (!reader) {
        const ab = await res.arrayBuffer();
        if (ab.byteLength > maxBytes) {
          opts.onDiagnostic?.({ status: res.status, reason: 'too_large', url: currentUrl });
          return null;
        }
        rawBytes = Buffer.from(ab);
      } else {
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.length;
            if (total > maxBytes) {
              await reader.cancel();
              opts.onDiagnostic?.({ status: res.status, reason: 'too_large', url: currentUrl });
              return null;
            }
            chunks.push(value);
          }
        }
        rawBytes = Buffer.concat(chunks);
      }

      return { contentType: res.headers.get('content-type') || '', bytes: rawBytes };
    } catch {
      opts.onDiagnostic?.({ reason: 'fetch_failed', url: currentUrl });
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  return null;
}

/** Fetch an image URL and normalise it to webp (null when not a decodable image). */
export async function safeFetchUrl(initialUrl: string, opts: FetchLogoOptions = {}): Promise<ProcessedImage | null> {
  const raw = await safeFetchRaw(initialUrl, opts);
  if (!raw) return null;
  const processed = await processImageBytes(raw.bytes, raw.contentType, opts.maxBytes ?? LOGO_FETCH_MAX_BYTES);
  if (!processed) opts.onDiagnostic?.({ status: 200, reason: 'not_image', url: initialUrl });
  return processed;
}

export function getImageDimensions(buf: Buffer): { width: number; height: number } | null {
  if (!buf || buf.length < 8) return null;

  try {
    // 1. PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      if (buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        return { width, height };
      }
    }

    // 2. GIF: GIF87a or GIF89a
    if (buf.toString('ascii', 0, 3) === 'GIF') {
      if (buf.length >= 10) {
        return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
      }
    }

    // 3. ICO: 00 00 01 00
    if (buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) {
      const count = buf.readUInt16LE(4);
      let maxW = 0;
      let maxH = 0;
      for (let i = 0; i < count && 6 + (i + 1) * 16 <= buf.length; i++) {
        const off = 6 + i * 16;
        const w = buf[off] === 0 ? 256 : buf[off];
        const h = buf[off + 1] === 0 ? 256 : buf[off + 1];
        if (w > maxW) maxW = w;
        if (h > maxH) maxH = h;
      }
      if (maxW > 0 && maxH > 0) return { width: maxW, height: maxH };
    }

    // 4. JPEG: FF D8
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset < buf.length - 1) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        while (buf[offset] === 0xff && offset < buf.length) offset++;
        if (offset >= buf.length) break;
        const marker = buf[offset++];
        if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
        if (offset + 2 > buf.length) break;
        const len = buf.readUInt16BE(offset);
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
          if (offset + 7 <= buf.length) {
            const h = buf.readUInt16BE(offset + 3);
            const w = buf.readUInt16BE(offset + 5);
            return { width: w, height: h };
          }
        }
        offset += len;
      }
    }

    // 5. WebP: RIFF .... WEBP
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunkType = buf.toString('ascii', 12, 16);
      if (chunkType === 'VP8 ' && buf.length >= 30) {
        const w = buf.readUInt16LE(26) & 0x3fff;
        const h = buf.readUInt16LE(28) & 0x3fff;
        return { width: w, height: h };
      }
      if (chunkType === 'VP8L' && buf.length >= 25) {
        const b0 = buf[21];
        const b1 = buf[22];
        const b2 = buf[23];
        const b3 = buf[24];
        const val = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
        const w = 1 + (val & 0x3fff);
        const h = 1 + ((val >>> 14) & 0x3fff);
        return { width: w, height: h };
      }
      if (chunkType === 'VP8X' && buf.length >= 30) {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: w, height: h };
      }
    }

    // 6. SVG
    const head = buf.toString('utf8', 0, Math.min(buf.length, 2048)).toLowerCase();
    if (head.includes('<svg') || head.includes('<?xml')) {
      const vb = head.match(/viewbox\s*=\s*["']([0-9.-]+)\s+([0-9.-]+)\s+([0-9.]+)\s+([0-9.]+)["']/i);
      if (vb) {
        return { width: Math.round(parseFloat(vb[3])), height: Math.round(parseFloat(vb[4])) };
      }
      const wm = head.match(/width\s*=\s*["']([0-9.]+)p?x?["']/i);
      const hm = head.match(/height\s*=\s*["']([0-9.]+)p?x?["']/i);
      if (wm && hm) {
        return { width: Math.round(parseFloat(wm[1])), height: Math.round(parseFloat(hm[1])) };
      }
      return { width: 100, height: 100 }; // scalable vector default
    }
  } catch {
    return null;
  }

  return null;
}



export interface HomepageMeta {
  title?: string;
  ogSiteName?: string;
  htmlIconUrl?: string;
  /** every <link rel=icon|apple-touch-icon>, absolute href + largest declared edge (0 = undeclared) */
  iconLinks?: Array<{ href: string; size: number; apple: boolean }>;
  ogImage?: string;
  manifestUrl?: string;
}

/** Pull icon/manifest links and og:image out of an HTML head (pure). */
export function parseHeadAssets(head: string, baseUrl: string): Pick<HomepageMeta, 'iconLinks' | 'ogImage' | 'manifestUrl'> {
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  const abs = (h: string) => { try { return new URL(decodeHtmlEntities(h), baseUrl).toString(); } catch { return null; } };
  const iconLinks: Array<{ href: string; size: number; apple: boolean }> = [];
  let manifestUrl: string | undefined;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attr(m[0], 'rel')?.slice(1).find(Boolean) || '').toLowerCase().split(/\s+/);
    const hrefRaw = attr(m[0], 'href')?.slice(1).find(Boolean);
    const href = hrefRaw ? abs(hrefRaw) : null;
    if (!href) continue;
    if (rel.includes('manifest')) manifestUrl = href;
    const apple = rel.some((r) => r.startsWith('apple-touch-icon'));
    if (apple || rel.includes('icon')) {
      iconLinks.push({ href, size: maxDeclaredSize(attr(m[0], 'sizes')?.slice(1).find(Boolean)), apple });
    }
  }
  let ogImage: string | undefined;
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    if (/\bproperty\s*=\s*["']og:image["']/i.test(m[0])) {
      const c = attr(m[0], 'content')?.slice(1).find(Boolean);
      const a = c ? abs(c) : null;
      if (a) { ogImage = a; break; }
    }
  }
  return { iconLinks, ogImage, manifestUrl };
}

export async function fetchHomepageMeta(
  domain: string,
  opts: FetchLogoOptions = {}
): Promise<HomepageMeta | null> {
  const fetchFn = opts.fetchFn || globalFetchOverride || globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 3000;
  const maxBytes = 64 * 1024;
  let currentUrl = `https://${domain}`;
  const maxRedirects = opts.maxRedirects ?? 3;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;

    try {
      const validator = opts.assertSafeHost || assertSafeHost;
      await validator(parsed.hostname);
    } catch {
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          'User-Agent': 'CareerAgent-Logo-Bot/1.0 (+https://careeragent.fyi)',
          'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
        signal: controller.signal,
      });

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        if (!location) return null;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (res.status !== 200) return null;

      const text = await res.text().catch(() => '');
      const head = text.slice(0, maxBytes);

      let title: string | undefined;
      const titleMatch = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch) {
        title = decodeHtmlEntities(titleMatch[1].trim());
      }

      let ogSiteName: string | undefined;
      const ogMatch =
        head.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i) ||
        head.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name["']/i);
      if (ogMatch) {
        ogSiteName = decodeHtmlEntities(ogMatch[1].trim());
      }

      let htmlIconUrl: string | undefined;
      const iconMatch =
        head.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]+href=["']([^"']+)["']/i) ||
        head.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["'](?:shortcut )?icon["']/i) ||
        head.match(/<link[^>]+rel=["']apple-touch-icon(?:-precomposed)?["'][^>]+href=["']([^"']+)["']/i) ||
        head.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']apple-touch-icon(?:-precomposed)?["']/i);

      if (iconMatch) {
        try {
          htmlIconUrl = new URL(iconMatch[1], currentUrl).toString();
        } catch {}
      }

      return { title, ogSiteName, htmlIconUrl, ...parseHeadAssets(head, currentUrl) };
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  return null;
}

export interface FetchLogoResult {
  contentType: string;
  bytes: Buffer;
  /** domain provenance kept for company_domains.source */
  source: 'direct' | 'google';
  /** waterfall tier the winning image came from */
  via?: LogoTier;
  width?: number;
  height?: number;
  svg?: boolean;
  /** best available image is under LOGO_MIN_PX: store it flagged, the endpoint will not serve it by default */
  lowRes?: boolean;
  domain?: string;
}

export function isSvgImage(contentType?: string | null, buffer?: Buffer): boolean {
  if (contentType?.toLowerCase().includes('svg')) return true;
  if (buffer && buffer.length >= 4) {
    const head = buffer.toString('utf8', 0, Math.min(buffer.length, 2048)).toLowerCase();
    if (head.includes('<svg') || head.includes('<?xml')) return true;
  }
  return false;
}

// ---- Wikidata (tier 2): company entity whose official website (P856) is this domain -> its logo image (P154) on Commons ----

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const WD_TTL_MS = 24 * 3600 * 1000;
const wikidataCache = new Map<string, { at: number; url: string | null }>();
export const clearWikidataCache = () => wikidataCache.clear();

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '');
export function hostMatchesDomain(host: string, domain: string): boolean {
  const h = bareHost(host), d = bareHost(domain);
  return h === d || h.endsWith('.' + d) || d.endsWith('.' + h);
}

/** Commons file URL of the logo of the Wikidata entity whose P856 host matches `domain`, or null. Cached per domain for 24 h. */
export async function wikidataLogoUrl(name: string, domain: string, opts: FetchLogoOptions = {}): Promise<string | null> {
  const hit = wikidataCache.get(domain);
  if (hit && Date.now() - hit.at < WD_TTL_MS) return hit.url;
  const json = async (url: string): Promise<any> => {
    const r = await safeFetchRaw(url, { ...opts, accept: 'application/json', maxBytes: 512 * 1024 });
    if (!r) return null;
    try { return JSON.parse(r.bytes.toString('utf8')); } catch { return null; }
  };
  let found: string | null = null;
  try {
    const search = await json(`${WIKIDATA_API}?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&type=item&limit=5&format=json`);
    const ids: string[] = (search?.search || []).map((x: any) => x.id).filter(Boolean);
    // wbgetclaims per property: a big company's full claim list can run to megabytes
    for (const id of ids.slice(0, 3)) {
      const claims = (p: string) => json(`${WIKIDATA_API}?action=wbgetclaims&entity=${id}&property=${p}&format=json`).then((r) => (r?.claims?.[p] || []) as any[]);
      const sites: string[] = (await claims('P856')).map((c) => c?.mainsnak?.datavalue?.value).filter((v) => typeof v === 'string');
      const ok = sites.some((u) => { try { return hostMatchesDomain(new URL(u).hostname, domain); } catch { return false; } });
      if (!ok) continue;
      const logos = await claims('P154');
      const pick = logos.find((c) => c.rank === 'preferred') || logos[0];
      const file = pick?.mainsnak?.datavalue?.value;
      if (typeof file === 'string' && file) {
        found = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}`;
        break;
      }
    }
  } catch {
    found = null;
  }
  wikidataCache.set(domain, { at: Date.now(), url: found });
  return found;
}

export interface WaterfallOptions extends FetchLogoOptions {
  /** curated direct logo URL (tier 1) */
  overrideUrl?: string;
  /** company name for the Wikidata lookup (skipped when absent) */
  companyName?: string;
  /** homepage meta already fetched by the caller */
  meta?: HomepageMeta | null;
  /** legacy: icon URL from the homepage <link> */
  htmlIconUrl?: string;
}

/**
 * Quality waterfall for one domain, best source first: curated override > Wikidata > homepage assets
 * (apple-touch-icon, declared <link rel=icon> sizes largest first, manifest icons, square og:image, favicon.ico) > Google s2.
 * Every candidate is decoded and normalised to webp; the best by real pixel size wins (SVG best), and the walk stops
 * as soon as one is >= LOGO_GOOD_PX. When the winner is under LOGO_MIN_PX it is returned with lowRes=true.
 */
export async function fetchLogoForDomain(domain: string, opts: WaterfallOptions = {}): Promise<FetchLogoResult | null> {
  type C = FetchLogoResult & { tier: LogoTier; width: number; height: number; svg: boolean };
  const cands: C[] = [];
  const tried = new Set<string>();
  const best = () => pickBest(cands);
  const done = () => { const b = best(); return !!b && isGoodEnough(b); };

  const add = async (url: string, tier: LogoTier, source: 'direct' | 'google', accept?: (w: number, h: number) => boolean) => {
    if (tried.has(url)) return;
    tried.add(url);
    const r = await safeFetchUrl(url, opts);
    if (!r?.width || !r.height) return;
    if (accept && !accept(r.width, r.height)) {
      opts.onDiagnostic?.({ status: 200, reason: 'not_image', url });
      return;
    }
    cands.push({ contentType: r.contentType, bytes: r.bytes, source, via: tier, tier, width: r.width, height: r.height, svg: !!r.svg, domain });
  };

  // 1. curated override
  if (opts.overrideUrl) await add(opts.overrideUrl, 'override', 'direct');

  // 2. Wikidata
  if (!done() && opts.companyName) {
    const u = await wikidataLogoUrl(opts.companyName, domain, opts).catch(() => null);
    if (u) await add(u, 'wikidata', 'direct');
  }

  // 3. the site itself
  if (!done()) {
    const meta = opts.meta !== undefined ? opts.meta : await fetchHomepageMeta(domain, opts).catch(() => null);
    const links = [...(meta?.iconLinks || [])].sort((x, y) => y.size - x.size || Number(y.apple) - Number(x.apple));
    const urls = [`https://${domain}/apple-touch-icon.png`, ...links.map((l) => l.href)];
    if (opts.htmlIconUrl) urls.push(opts.htmlIconUrl);
    for (const u of urls.slice(0, 5)) {
      await add(u, 'site', 'direct');
      if (done()) break;
    }
    if (!done() && meta?.manifestUrl) {
      const m = await safeFetchRaw(meta.manifestUrl, { ...opts, accept: 'application/json', maxBytes: 256 * 1024 }).catch(() => null);
      let icons: Array<{ src?: string; sizes?: string }> = [];
      try { icons = JSON.parse(m?.bytes.toString('utf8') || '{}').icons || []; } catch {}
      const ordered = icons
        .filter((i) => typeof i?.src === 'string')
        .sort((x, y) => maxDeclaredSize(y.sizes) - maxDeclaredSize(x.sizes))
        .slice(0, 2);
      for (const i of ordered) {
        let href: string;
        try { href = new URL(i.src as string, meta.manifestUrl).toString(); } catch { continue; }
        await add(href, 'site', 'direct');
        if (done()) break;
      }
    }
    if (!done() && meta?.ogImage) await add(meta.ogImage, 'site', 'direct', isSquareish);
    if (!done() && (!best() || isLowRes(best()!))) await add(`https://${domain}/favicon.ico`, 'site', 'direct');
  }

  // 4. Google s2 (a 16px globe comes back for unknown sites: needs >= 48px)
  if (!done()) {
    await add(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=256`, 'google', 'google', (w, h) => w >= 48 && h >= 48);
  }

  const b = best();
  if (!b) return null;
  return { ...b, lowRes: isLowRes(b) };
}

/** True when the domain's registrable label shares a token with the company name (citi -> jobs.citi.com). */
export function domainLooksLikeCompany(companyKey: string, domain: string): boolean {
  const parts = domain.toLowerCase().split('.');
  const sld = parts.length > 2 && parts[parts.length - 2].length <= 3 ? parts[parts.length - 3] : parts[parts.length - 2] || '';
  const name = companyKey.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!sld || !name) return false;
  if (name.includes(sld) || sld.includes(name)) return true;
  return companyKey.toLowerCase().split(/[^a-z0-9]+/).some((t) => t.length >= 3 && sld.includes(t));
}

/**
 * Tightened prefetch and ingestion image filter:
 * Rejects blank, placeholder, 1x1, solid colour, and tiny files.
 */
export function isPlaceholderOrBlankImage(
  buffer: Buffer,
  contentType?: string | null
): { isPlaceholder: boolean; reason?: string } {
  if (!buffer || buffer.length === 0) {
    return { isPlaceholder: true, reason: 'empty_buffer' };
  }

  // 1. Tiny file rejection (< 100 bytes is almost always a 1x1 tracker / spacer pixel)
  if (buffer.length < 100) {
    return { isPlaceholder: true, reason: `tiny_file_${buffer.length}_bytes` };
  }

  const ct = (contentType || '').toLowerCase();
  const isSvg =
    ct.includes('svg') ||
    (buffer.length >= 4 &&
      buffer.toString('utf8', 0, Math.min(buffer.length, 128)).toLowerCase().includes('<svg'));

  // 2. SVG-specific blank / placeholder checks
  if (isSvg) {
    const text = buffer.toString('utf8');
    const clean = text.replace(/<!--[\s\S]*?-->/g, '').trim();
    if (clean.length < 80) {
      return { isPlaceholder: true, reason: 'svg_too_short' };
    }
    const hasVisuals = /<(?:path|circle|ellipse|line|polygon|polyline|text|image|use)\b/i.test(clean);
    if (!hasVisuals) {
      const hasMeaningfulRect = /<rect\b[^>]*\b(?:rx|ry|transform)\b/i.test(clean);
      if (!hasMeaningfulRect) {
        return { isPlaceholder: true, reason: 'svg_no_visual_shapes' };
      }
    }
    return { isPlaceholder: false };
  }

  // 3. Dimension check (1x1, 2x2, or < 16x16)
  const dims = getImageDimensions(buffer);
  if (dims) {
    if (dims.width <= 2 || dims.height <= 2) {
      return { isPlaceholder: true, reason: `dimensions_1x1_or_tiny_${dims.width}x${dims.height}` };
    }
    if (dims.width < 16 || dims.height < 16) {
      return { isPlaceholder: true, reason: `dimensions_under_16px_${dims.width}x${dims.height}` };
    }
  }

  // 4. PNG decompression for transparency and solid single colour detection
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
  ) {
    try {
      const idatChunks: Buffer[] = [];
      let offset = 8;
      let colorType = 6;
      let bitDepth = 8;
      let width = 0;
      let height = 0;

      while (offset < buffer.length - 8) {
        const chunkLen = buffer.readUInt32BE(offset);
        const chunkType = buffer.toString('ascii', offset + 4, offset + 8);
        if (chunkType === 'IHDR') {
          width = buffer.readUInt32BE(offset + 8);
          height = buffer.readUInt32BE(offset + 12);
          bitDepth = buffer[offset + 16];
          colorType = buffer[offset + 17];
        } else if (chunkType === 'IDAT') {
          idatChunks.push(buffer.subarray(offset + 8, offset + 8 + chunkLen));
        } else if (chunkType === 'IEND') {
          break;
        }
        offset += 12 + chunkLen;
      }

      if (idatChunks.length > 0 && width > 0 && height > 0) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const zlib = require('zlib');
        const raw = zlib.inflateSync(Buffer.concat(idatChunks));

        if (bitDepth === 8 && (colorType === 2 || colorType === 6)) {
          const bytesPerPixel = colorType === 6 ? 4 : 3;
          const stride = 1 + width * bytesPerPixel;
          let nonTransparentCount = 0;
          let firstR = -1;
          let firstG = -1;
          let firstB = -1;
          let allSameColor = true;

          const stepY = Math.max(1, Math.floor(height / 32));
          const stepX = Math.max(1, Math.floor(width / 32));

          for (let y = 0; y < height; y += stepY) {
            const rowOffset = y * stride + 1;
            for (let x = 0; x < width; x += stepX) {
              const pxOffset = rowOffset + x * bytesPerPixel;
              if (pxOffset + bytesPerPixel <= raw.length) {
                const r = raw[pxOffset];
                const g = raw[pxOffset + 1];
                const b = raw[pxOffset + 2];
                const a = colorType === 6 ? raw[pxOffset + 3] : 255;

                if (a > 10) {
                  nonTransparentCount++;
                  if (firstR === -1) {
                    firstR = r;
                    firstG = g;
                    firstB = b;
                  } else if (Math.abs(r - firstR) > 2 || Math.abs(g - firstG) > 2 || Math.abs(b - firstB) > 2) {
                    allSameColor = false;
                  }
                }
              }
            }
          }

          if (colorType === 6 && nonTransparentCount === 0) {
            return { isPlaceholder: true, reason: 'blank_transparent' };
          }
          if (nonTransparentCount > 0 && allSameColor) {
            return { isPlaceholder: true, reason: 'solid_single_colour' };
          }
        }
      }
    } catch {
      // Decompression error; pass through
    }
  }

  return { isPlaceholder: false };
}

const inFlightLogoMap = new Map<string, Promise<FetchLogoResult | null>>();

export async function fetchLogoThrottled(
  companyKey: string,
  domainCandidates: string[] | CandidateDomainInfo[],
  opts: FetchLogoOptions = {}
): Promise<FetchLogoResult | null> {
  const existing = inFlightLogoMap.get(companyKey);
  if (existing) return existing;

  const candidateInfos: CandidateDomainInfo[] = domainCandidates.map((c) =>
    typeof c === 'string' ? { domain: c, isGuessed: false, trusted: true } : c
  );

  const promise = (async () => {
    return await logoFetchLimiter.run(async () => {
      const score = (r: FetchLogoResult) => candidateScore({ width: r.width ?? 0, height: r.height ?? 0, svg: !!r.svg });
      let fallbackLow: FetchLogoResult | null = null; // best low-res result, used only when no domain gives a proper logo
      for (const item of candidateInfos) {
        if (item.isGuessed && companyKey.replace(/[^a-z0-9]/g, '').length < 4) continue; // too short/generic to guess safely
        if (item.isGuessed || (!item.trusted && !domainLooksLikeCompany(companyKey, item.domain))) {
          // Guard 3: Guard against wrong guesses:
          // accept a guessed (non-job-row) domain only if the logo passes the 48px check
          // AND the homepage <title> or og:site_name loosely matches the company name
          const meta = await fetchHomepageMeta(item.domain, opts);
          const titleMatch =
            meta &&
            (looselyMatchesCompany(companyKey, meta.title || '') ||
              looselyMatchesCompany(companyKey, meta.ogSiteName || ''));

          if (!titleMatch) {
            continue;
          }

          const res = await fetchLogoForDomain(item.domain, { ...opts, companyName: companyKey, meta });
          if (res && res.width && res.height && res.width >= 48 && res.height >= 48) {
            if (!res.lowRes) return res;
            if (!fallbackLow || score(res) > score(fallbackLow)) fallbackLow = res;
          }
        } else {
          // Real job row or seed domain
          const res = await fetchLogoForDomain(item.domain, { ...opts, companyName: companyKey });
          if (res) {
            if (!res.lowRes) return res;
            if (!fallbackLow || score(res) > score(fallbackLow)) fallbackLow = res;
          }
        }
      }
      return fallbackLow;
    });
  })().finally(() => {
    inFlightLogoMap.delete(companyKey);
  });

  inFlightLogoMap.set(companyKey, promise);
  return promise;
}

export function matchesEtag(headerEtag?: string, currentEtag?: string): boolean {
  if (!headerEtag || !currentEtag) return false;
  const cleanHeader = headerEtag.replace(/^W\//, '').trim();
  const cleanCurrent = currentEtag.replace(/^W\//, '').trim();
  return cleanHeader === cleanCurrent || headerEtag.trim() === '*';
}

export async function getCompanyDomain(companyKey: string): Promise<string | null> {
  const row = await DB.prepare(
    'SELECT domain FROM company_domains WHERE company_key = ?'
  ).bind(companyKey).first<{ domain: string }>().catch(() => null);
  return row?.domain || null;
}

/** Upsert a normalised logo (webp) with its size and low_res flag; false on DB error. */
export async function storeLogo(key: string, l: { contentType: string; bytes: Buffer; width?: number; height?: number; lowRes?: boolean; via?: string }): Promise<boolean> {
  try {
    await pool.query(
      `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found, low_res, width, height, via)
       VALUES ($1, $2, $3, NOW(), FALSE, $4, $5, $6, $7)
       ON CONFLICT (company_key) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at,
         not_found = FALSE, low_res = EXCLUDED.low_res, width = EXCLUDED.width, height = EXCLUDED.height, via = EXCLUDED.via`,
      [key, l.contentType, l.bytes, !!l.lowRes, l.width ?? null, l.height ?? null, l.via ?? null]
    );
    return true;
  } catch {
    return false;
  }
}

export async function logoRoutes(app: FastifyInstance, opts: { fetchFn?: typeof fetch } = {}) {
  app.get('/v1/logos/:company', async (request, reply) => {
    // Public image consumed by <img> on careeragent.fyi; helmet's default same-origin CORP would block it.
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    const rawCompany = (request.params as { company?: string }).company || '';
    if (isTenantIdLike(rawCompany)) {
      return reply.status(404).header('Cache-Control', 'public, max-age=86400').send({ error: 'Not found' });
    }
    const key = normalizeCompanyKey(rawCompany);
    if (!key || key.length > 120 || isTenantIdLike(key)) {
      return reply.status(404).header('Cache-Control', 'public, max-age=86400').send({ error: 'Not found' });
    }

    // 1. Check DB cache
    // Primary, not the read replica: the cache table is written to the primary and is not replicated.
    const allowLow = (request.query as { allow_low?: string }).allow_low === '1';
    const notFound = () => reply.status(404).header('Cache-Control', 'public, max-age=86400').send({ error: 'Not found' });
    const cached = await DB.prepare(
      'SELECT content_type, bytes, fetched_at, not_found, low_res FROM company_logos WHERE company_key = ?'
    ).bind(key).first<{ content_type: string | null; bytes: Buffer | null; fetched_at: string; not_found: boolean; low_res: boolean | null }>();

    if (cached) {
      const ageMs = Date.now() - new Date(cached.fetched_at).getTime();
      if (ageMs < LOGO_CACHE_TTL_MS) {
        if (cached.not_found) {
          return reply.status(404).header('Cache-Control', 'public, max-age=86400').send({ error: 'Not found' });
        }
        if (cached.low_res && !allowLow) return notFound();
        if (cached.bytes && cached.content_type !== 'image/webp') {
          // legacy row (raw favicon, e.g. image/x-icon): re-encode once, or 404 if it cannot be decoded; never serve it as stored
          const n = await normalizeLogo(cached.bytes, cached.content_type);
          if (!n || (isLowRes(n) && !allowLow)) return notFound();
          await storeLogo(key, { ...n, lowRes: isLowRes(n) });
          cached.bytes = n.bytes;
          cached.content_type = n.contentType;
        }
        if (cached.bytes) {
          const etag = `"${crypto.createHash('sha256').update(cached.bytes).digest('hex')}"`;
          if (matchesEtag(request.headers['if-none-match'], etag)) {
            return reply.status(304).send();
          }
          return reply
            .status(200)
            .header('Cache-Control', `public, max-age=${LOGO_CACHE_TTL_S}, immutable`)
            .header('ETag', etag)
            .type(cached.content_type || 'image/webp')
            .send(cached.bytes);
        }
      }
    }

    // 1b. Direct logo URL override (config map or company_logo_overrides table)
    const overrideUrl = await getLogoUrlOverride(key);
    if (overrideUrl) {
      const fetched = await safeFetchUrl(overrideUrl, { fetchFn: opts.fetchFn });
      if (fetched && !isPlaceholderOrBlankImage(fetched.bytes, fetched.contentType).isPlaceholder) {
        await storeLogo(key, { ...fetched, via: 'override' });
        const etag = `"${crypto.createHash('sha256').update(fetched.bytes).digest('hex')}"`;
        return reply
          .status(200)
          .header('Cache-Control', `public, max-age=${LOGO_CACHE_TTL_S}, immutable`)
          .header('ETag', etag)
          .type(fetched.contentType)
          .send(fetched.bytes);
      }
    }

    // 2. Resolve domain: check company_domains table FIRST, then jobs data
    const domainRow = await DB.prepare(
      'SELECT domain FROM company_domains WHERE company_key = ?'
    ).bind(key).first<{ domain: string }>().catch(() => null);

    const { results: jobRows } = await DB.read(
      `SELECT apply_url, url FROM jobs
       WHERE company_key(company) = ? AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL
       ORDER BY posted_at DESC NULLS LAST, created_at DESC
       LIMIT 5`
    ).bind(key).all<{ apply_url?: string | null; url?: string | null }>();

    // Only companies we actually list (or have an explicit domain override for):
    // otherwise anyone could make this server fetch arbitrary domains and grow the cache table.
    if (jobRows.length === 0 && !domainRow) {
      return reply.status(404).header('Cache-Control', 'public, max-age=3600').send({ error: 'Not found' });
    }

    const domainCandidates = resolveDomainCandidatesDetailed(key, jobRows, domainRow?.domain);

    if (domainCandidates.length === 0) {
      await pool.query(
        `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
         VALUES ($1, NULL, NULL, NOW(), TRUE)
         ON CONFLICT (company_key) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, not_found = TRUE, bytes = NULL, content_type = NULL, low_res = FALSE`,
        [key]
      ).catch(() => {});
      return reply.status(404).header('Cache-Control', 'public, max-age=86400').send({ error: 'Not found' });
    }

    // 3. Outbound fetch under concurrency limit
    const fetched = await fetchLogoThrottled(key, domainCandidates, { fetchFn: opts.fetchFn });

    if (!fetched) {
      await pool.query(
        `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
         VALUES ($1, NULL, NULL, NOW(), TRUE)
         ON CONFLICT (company_key) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, not_found = TRUE, bytes = NULL, content_type = NULL, low_res = FALSE`,
        [key]
      ).catch(() => {});
      return reply.status(404).header('Cache-Control', 'public, max-age=86400').send({ error: 'Not found' });
    }

    // 4. Save to DB cache (a low-res winner is stored flagged and not served unless ?allow_low=1)
    await storeLogo(key, fetched);

    if (fetched.domain && fetched.source) {
      await pool.query(
        `INSERT INTO company_domains (company_key, domain, source)
         VALUES ($1, $2, $3)
         ON CONFLICT (company_key) DO UPDATE SET domain = EXCLUDED.domain, source = EXCLUDED.source
         WHERE company_domains.source NOT IN ('manual', 'curated')`,
        [key, fetched.domain, fetched.source]
      ).catch(() => {});
    }

    if (fetched.lowRes && !allowLow) return notFound();

    const etag = `"${crypto.createHash('sha256').update(fetched.bytes).digest('hex')}"`;
    return reply
      .status(200)
      .header('Cache-Control', `public, max-age=${LOGO_CACHE_TTL_S}, immutable`)
      .header('ETag', etag)
      .type(fetched.contentType)
      .send(fetched.bytes);
  });
}
