/**
 * scripts/prefetch-logos.ts
 *
 * Logo prefetcher for companies with >= 3 active, non-flagged jobs.
 *
 * Features:
 * - Selects companies with >=3 active, non-flagged jobs, ordered by job count desc (or random sample).
 * - Skips companies already fresh in company_logos (30-day TTL).
 * - Reuses exported domain-resolution + SSRF-guarded fetch code from src/logos.ts.
 * - Enforces candidate domain order: seed -> real job-row domains -> guessed domains.
 * - Google favicon service fallback (sz=256) when direct favicon fails, rejecting <48px images.
 * - Wrong-guess guard: guessed domains require logo >= 48px AND homepage title/og:site_name match.
 * - Bundled logo seeding via --seed-bundled (287 curated web logos from career-agent-web).
 * - Bounded worker concurrency (default <= 4).
 * - Polite rate limiting: global limiter + Google rate limiter (<=2 req/s) + per-host politeness.
 * - Flags:
 *     --limit N         Process at most N companies.
 *     --offset N        Skip N candidates (for batching/resuming).
 *     --random          Sample randomly across eligible companies instead of top job count.
 *     --dry-run         No DB writes; reports hit rate and failure breakdown (default).
 *     --write           Persist fetched logos and negative cache to company_logos.
 *     --seed-bundled    Idempotently seed bundled logos from career-agent-web.
 *     --concurrency N   Max concurrent workers (1-8, default 4).
 *     --rate N          Max global requests per second (default 4).
 *     --verbose, -v     Print per-company resolution details.
 */

import fs from 'fs';
import path from 'path';
import { pool } from '../src/db';
import {
  decodeHtmlEntities,
  DOMAIN_OVERRIDES,
  extractDomainFromUrl,
  fetchHomepageMeta,
  fetchLogoForDomain,
  GENERIC_COMPANY_NAMES,
  getImageDimensions,
  getLogoUrlOverride,
  isAtsOrAggregatorHost,
  isGenericCompanyName,
  isPlaceholderOrBlankImage,
  isTenantIdLike,
  isValidImage,
  looselyMatchesCompany,
  normalizeCompanyKey,
  resolveDomainCandidatesDetailed,
  safeFetchUrl,
  type FetchLogoDiagnostic,
  type FetchLogoOptions,
} from '../src/logos';

export function cleanCompanyName(name: string): string {
  return decodeHtmlEntities(name).replace(/\0/g, '').trim().toLowerCase();
}

export interface CliArgs {
  limit: number;
  offset: number;
  random: boolean;
  dryRun: boolean;
  write: boolean;
  seedBundled: boolean;
  concurrency: number;
  rateLimitPerSec: number;
  verbose: boolean;
}

export function parseArgs(args: string[]): CliArgs {
  let limit = 0; // 0 = unlimited
  let offset = 0;
  let random = false;
  let dryRun = false;
  let write = false;
  let seedBundled = false;
  let concurrency = 4;
  let rateLimitPerSec = 4;
  let verbose = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--limit') {
      limit = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--limit=')) {
      limit = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--offset') {
      offset = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--offset=')) {
      offset = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--random') {
      random = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--write') {
      write = true;
    } else if (arg === '--seed-bundled') {
      seedBundled = true;
    } else if (arg === '--concurrency') {
      concurrency = parseInt(args[++i] || '4', 10);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--rate') {
      rateLimitPerSec = parseInt(args[++i] || '4', 10);
    } else if (arg.startsWith('--rate=')) {
      rateLimitPerSec = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: npx tsx scripts/prefetch-logos.ts [options]
Options:
  --dry-run          Run without writing to DB (default)
  --write            Write results to company_logos and company_domains
  --seed-bundled     Seed bundled logos from career-agent-web
  --limit N          Limit candidate companies to process (0 = all)
  --offset N         Skip first N candidate companies
  --random           Sample randomly from candidates instead of ordering by job count
  --concurrency N    Worker concurrency (1-8, default 4)
  --rate N           Max outbound HTTP requests per second (default 4)
  --verbose, -v      Print per-company resolution details
  --help, -h         Show this message
`);
      process.exit(0);
    }
  }

  // Default to --dry-run if neither --write nor --dry-run is explicitly specified
  if (!write && !dryRun) {
    dryRun = true;
  }
  if (write && dryRun) {
    console.error('Cannot specify both --write and --dry-run. Pick one.');
    process.exit(1);
  }

  // Concurrency bounds (1-8, default 4)
  if (Number.isNaN(concurrency)) {
    concurrency = 4;
  } else {
    concurrency = Math.max(1, Math.min(8, concurrency));
  }
  rateLimitPerSec = Math.max(1, rateLimitPerSec || 4);

  return { limit, offset, random, dryRun, write, seedBundled, concurrency, rateLimitPerSec, verbose };
}

/** Global rate limiter (sliding delay). */
export class GlobalRateLimiter {
  private lastTime = 0;
  private minIntervalMs: number;

  constructor(requestsPerSecond: number) {
    this.minIntervalMs = Math.ceil(1000 / requestsPerSecond);
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    const targetTime = Math.max(now, this.lastTime + this.minIntervalMs);
    const delay = targetTime - now;
    this.lastTime = targetTime;
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** Per-host politeness limiter: enforces concurrency=1 per host and a polite gap. */
export class HostPolitenessLimiter {
  private inFlight = new Map<string, Promise<void>>();
  private lastAccess = new Map<string, number>();

  constructor(private readonly politeDelayMs: number = 500) {}

  async runWithHost<T>(host: string, fn: () => Promise<T>): Promise<T> {
    const normalized = host.toLowerCase().trim();
    while (this.inFlight.has(normalized)) {
      await this.inFlight.get(normalized);
    }

    let release: () => void;
    const lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.inFlight.set(normalized, lock);

    try {
      const last = this.lastAccess.get(normalized) || 0;
      const elapsed = Date.now() - last;
      if (elapsed < this.politeDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, this.politeDelayMs - elapsed));
      }
      const res = await fn();
      this.lastAccess.set(normalized, Date.now());
      return res;
    } finally {
      this.inFlight.delete(normalized);
      release!();
    }
  }
}

export type FailureReason =
  | 'no_domain'
  | 'ats_only'
  | 'fetch_failed'
  | 'not_image'
  | 'shared_host'
  | 'generic_name';

export interface CompanyCandidate {
  company_key: string;
  job_count: number;
}

export interface PrefetchStats {
  total: number;
  hits: number;
  sources: {
    direct: number;
    google: number;
  };
  failures: {
    no_domain: number;
    ats_only: number;
    fetch_failed: number;
    not_image: number;
    shared_host: number;
    generic_name: number;
  };
}

/**
 * Safety net tracker: detects shared hosts (>3 claimants in this run or in DB).
 */
export class SharedHostTracker {
  private runClaimants = new Map<string, Set<string>>();
  public sharedHosts = new Set<string>();
  private dbCheckedDomains = new Map<string, number>();

  constructor(
    private readonly getDbClaimantsCount?: (domain: string) => Promise<number>,
    initialSharedHosts?: Iterable<string>
  ) {
    if (initialSharedHosts) {
      for (const h of initialSharedHosts) {
        this.sharedHosts.add(h.toLowerCase().trim());
      }
    }
  }

  async isKnownSharedHost(domain: string): Promise<boolean> {
    const d = domain.toLowerCase().trim();
    if (this.sharedHosts.has(d)) return true;

    if (this.getDbClaimantsCount) {
      let count = this.dbCheckedDomains.get(d);
      if (count === undefined) {
        count = await this.getDbClaimantsCount(d);
        this.dbCheckedDomains.set(d, count);
      }
      if (count > 3) {
        this.sharedHosts.add(d);
        return true;
      }
    }
    return false;
  }

  async recordAndCheck(domain: string, companyKey: string): Promise<{ isShared: boolean; count: number }> {
    const d = domain.toLowerCase().trim();
    const key = cleanCompanyName(companyKey);

    if (await this.isKnownSharedHost(d)) {
      let claimants = this.runClaimants.get(d);
      if (!claimants) {
        claimants = new Set<string>();
        this.runClaimants.set(d, claimants);
      }
      claimants.add(key);
      const dbCount = this.dbCheckedDomains.get(d) || 0;
      return { isShared: true, count: Math.max(dbCount, claimants.size) };
    }

    let claimants = this.runClaimants.get(d);
    if (!claimants) {
      claimants = new Set<string>();
      this.runClaimants.set(d, claimants);
    }
    claimants.add(key);

    if (claimants.size > 3) {
      this.sharedHosts.add(d);
      return { isShared: true, count: claimants.size };
    }

    return { isShared: false, count: claimants.size };
  }

  getClaimants(domain: string): Set<string> {
    return this.runClaimants.get(domain.toLowerCase().trim()) || new Set();
  }

  getAllSharedHosts(): string[] {
    return Array.from(this.sharedHosts);
  }

  getRunClaimantsMap(): Map<string, Set<string>> {
    return this.runClaimants;
  }
}

export function classifyFailureWithoutCandidates(rawJobUrls: string[]): FailureReason {
  const hasAtsOnly =
    rawJobUrls.length > 0 &&
    rawJobUrls.every((u) => {
      try {
        return isAtsOrAggregatorHost(new URL(u).hostname);
      } catch {
        return false;
      }
    });

  return hasAtsOnly ? 'ats_only' : 'no_domain';
}

export async function resolveCompanyLogo(
  companyKey: string,
  jobRows: Array<{ apply_url: string | null; url: string | null }>,
  seedDomain: string | undefined,
  opts: {
    fetchFn?: typeof fetch;
    assertSafeHost?: (hostname: string) => Promise<void>;
    verbose?: boolean;
    sharedHostTracker?: SharedHostTracker;
  } = {}
): Promise<{
  success: boolean;
  reason?: FailureReason;
  domain?: string;
  source?: 'direct' | 'google';
  fetched?: { contentType: string; bytes: Buffer };
}> {
  const cleanKey = cleanCompanyName(companyKey);
  if (isGenericCompanyName(cleanKey) || isTenantIdLike(cleanKey)) {
    if (opts.verbose) {
      console.log(`[${companyKey}] Skipped generic/tenant company name: ${cleanKey}`);
    }
    return { success: false, reason: 'generic_name' };
  }

  // 0. Direct logo URL override
  const overrideUrl = await getLogoUrlOverride(cleanKey);
  if (overrideUrl) {
    const fetched = await safeFetchUrl(overrideUrl, { fetchFn: opts.fetchFn, assertSafeHost: opts.assertSafeHost });
    if (fetched) {
      const placeholderCheck = isPlaceholderOrBlankImage(fetched.bytes, fetched.contentType);
      if (!placeholderCheck.isPlaceholder) {
        if (opts.verbose) {
          console.log(`[${cleanKey}] HIT (direct override): ${overrideUrl} (${fetched.contentType}, ${fetched.bytes.length} bytes)`);
        }
        return {
          success: true,
          domain: extractDomainFromUrl(overrideUrl) || undefined,
          source: 'direct',
          fetched: { contentType: fetched.contentType, bytes: fetched.bytes },
        };
      }
    }
  }

  const detailedCandidates = resolveDomainCandidatesDetailed(cleanKey, jobRows, seedDomain);
  const rawUrls = jobRows.flatMap((r) => [r.apply_url, r.url]).filter(Boolean) as string[];
  const fallbackFailure = classifyFailureWithoutCandidates(rawUrls);

  // If no candidates at all
  if (detailedCandidates.length === 0) {
    if (opts.verbose) {
      console.log(`[${cleanKey}] FAILED: ${fallbackFailure} (candidates: 0, jobUrls: ${rawUrls.length})`);
    }
    return { success: false, reason: fallbackFailure };
  }

  const hasRealJobOrSeedCandidates = detailedCandidates.some((c) => !c.isGuessed);
  let sawNotImage = false;

  for (const item of detailedCandidates) {
    const diagnostics: FetchLogoDiagnostic[] = [];
    const fetchOpts: FetchLogoOptions = {
      fetchFn: opts.fetchFn,
      assertSafeHost: opts.assertSafeHost,
      onDiagnostic: (d) => {
        diagnostics.push(d);
        if (d.reason === 'not_image') sawNotImage = true;
      },
    };

    if (item.isGuessed) {
      // Guard 3: Guard against wrong guesses:
      // accept a guessed (non-job-row) domain only if the logo passes the 48px check
      // AND the homepage <title> or og:site_name loosely matches the company name
      const meta = await fetchHomepageMeta(item.domain, fetchOpts);
      const titleMatch =
        meta &&
        (looselyMatchesCompany(cleanKey, meta.title || '') ||
          looselyMatchesCompany(cleanKey, meta.ogSiteName || ''));

      if (!titleMatch) {
        if (opts.verbose) {
          console.log(`[${cleanKey}] Rejected guessed domain ${item.domain}: title mismatch ("${meta?.title || ''}")`);
        }
        continue;
      }

      const fetched = await fetchLogoForDomain(item.domain, {
        ...fetchOpts,
        htmlIconUrl: meta?.htmlIconUrl,
      });

      if (!fetched) continue;

      const dims = getImageDimensions(fetched.bytes);
      if (!dims || dims.width < 48 || dims.height < 48) {
        if (opts.verbose) {
          console.log(`[${cleanKey}] Rejected guessed domain ${item.domain}: logo < 48px (${dims?.width}x${dims?.height})`);
        }
        continue;
      }

      const placeholderCheck = isPlaceholderOrBlankImage(fetched.bytes, fetched.contentType);
      if (placeholderCheck.isPlaceholder) {
        sawNotImage = true;
        if (opts.verbose) {
          console.log(`[${cleanKey}] Rejected guessed domain ${item.domain}: placeholder/blank logo (${placeholderCheck.reason})`);
        }
        continue;
      }

      // Check shared host safety net
      if (opts.sharedHostTracker) {
        const check = await opts.sharedHostTracker.recordAndCheck(item.domain, cleanKey);
        if (check.isShared) {
          console.warn(`[shared_host] Detected shared domain: ${item.domain} (claimed by ${check.count} companies)`);
          return { success: false, reason: 'shared_host', domain: item.domain };
        }
      }

      if (opts.verbose) {
        console.log(`[${cleanKey}] HIT (guessed verified): ${item.domain} via ${fetched.source} (${fetched.contentType}, ${fetched.bytes.length} bytes, ${dims.width}x${dims.height})`);
      }

      return {
        success: true,
        domain: item.domain,
        source: fetched.source,
        fetched: { contentType: fetched.contentType, bytes: fetched.bytes },
      };
    } else {
      // Real job-row domain or seedDomain
      const fetched = await fetchLogoForDomain(item.domain, fetchOpts);
      if (fetched) {
        const placeholderCheck = isPlaceholderOrBlankImage(fetched.bytes, fetched.contentType);
        if (placeholderCheck.isPlaceholder) {
          sawNotImage = true;
          if (opts.verbose) {
            console.log(`[${cleanKey}] Rejected job/seed domain ${item.domain}: placeholder/blank logo (${placeholderCheck.reason})`);
          }
          continue;
        }
        // Check shared host safety net
        if (opts.sharedHostTracker) {
          const check = await opts.sharedHostTracker.recordAndCheck(item.domain, cleanKey);
          if (check.isShared) {
            console.warn(`[shared_host] Detected shared domain: ${item.domain} (claimed by ${check.count} companies)`);
            return { success: false, reason: 'shared_host', domain: item.domain };
          }
        }

        if (opts.verbose) {
          console.log(`[${cleanKey}] HIT (job/seed): ${item.domain} via ${fetched.source} (${fetched.contentType}, ${fetched.bytes.length} bytes)`);
        }
        return {
          success: true,
          domain: item.domain,
          source: fetched.source,
          fetched: { contentType: fetched.contentType, bytes: fetched.bytes },
        };
      }
    }
  }

  // All candidates failed
  let failureReason: FailureReason;
  if (!hasRealJobOrSeedCandidates) {
    // There were no real job-row domains, only guesses that failed verification
    failureReason = fallbackFailure;
  } else {
    failureReason = sawNotImage ? 'not_image' : 'fetch_failed';
  }

  if (opts.verbose) {
    console.log(`[${companyKey}] FAILED: ${failureReason} (candidates: ${detailedCandidates.length})`);
  }

  return { success: false, reason: failureReason };
}

export async function selectEligibleCompanies(
  limit: number = 0,
  offset: number = 0,
  random: boolean = false
): Promise<CompanyCandidate[]> {
  // Select companies with >= 3 active, visible jobs, skipping ones already fresh in company_logos (< 30 days)
  let sql = `
    SELECT company_key(j.company) AS company_key, count(*)::int AS job_count
    FROM jobs j
    LEFT JOIN company_logos cl ON cl.company_key = company_key(j.company)
      AND cl.fetched_at > NOW() - INTERVAL '30 days'
    WHERE j.status = 'active'
      AND j.is_flagged = false
      AND j.hidden_reason IS NULL
      AND company_key(j.company) NOT IN ('apply', 'careers', 'jobs', 'empleos', 'nc')
      AND cl.company_key IS NULL
    GROUP BY company_key(j.company)
    HAVING count(*) >= 3
  `;

  if (random) {
    sql += ` ORDER BY random()`;
  } else {
    // Process companies with the most active jobs first (100+ jobs first, then descending)
    sql += ` ORDER BY (CASE WHEN count(*) >= 100 THEN 0 ELSE 1 END), count(*) DESC, company_key(j.company)`;
  }

  const params: any[] = [];
  if (limit > 0) {
    params.push(limit);
    sql += ` LIMIT $${params.length}`;
  }
  if (offset > 0) {
    params.push(offset);
    sql += ` OFFSET $${params.length}`;
  }

  const { rows } = await pool.query(sql, params);
  return rows.filter((r) => !isGenericCompanyName(r.company_key) && !isTenantIdLike(r.company_key));
}

export async function processCompany(
  companyKey: string,
  opts: {
    fetchFn?: typeof fetch;
    write: boolean;
    verbose?: boolean;
    tracker?: SharedHostTracker;
  }
): Promise<{ success: boolean; reason?: FailureReason; domain?: string; source?: 'direct' | 'google' }> {
  const cleanKey = cleanCompanyName(companyKey);
  if (isGenericCompanyName(cleanKey) || isTenantIdLike(cleanKey)) {
    if (opts.verbose) console.log(`[${companyKey}] Skipped generic/tenant company name: ${cleanKey}`);
    return { success: false, reason: 'generic_name' };
  }

  // Check direct URL override first
  const overrideUrl = await getLogoUrlOverride(cleanKey);
  if (overrideUrl) {
    const fetched = await safeFetchUrl(overrideUrl, { fetchFn: opts.fetchFn });
    if (fetched && !isPlaceholderOrBlankImage(fetched.bytes, fetched.contentType).isPlaceholder) {
      if (opts.write) {
        await pool.query(
          `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
           VALUES ($1, $2, $3, NOW(), FALSE)
           ON CONFLICT (company_key) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at, not_found = FALSE`,
          [cleanKey, fetched.contentType, fetched.bytes]
        ).catch(() => {});
      }
      return { success: true, domain: extractDomainFromUrl(overrideUrl) || undefined, source: 'direct' };
    }
  }

  // 1. Check company_domains override first
  const { rows: domainRows } = await pool.query<{ domain: string }>(
    `SELECT domain FROM company_domains WHERE company_key = $1`,
    [cleanKey]
  ).catch(() => ({ rows: [] }));
  const seedDomain = domainRows[0]?.domain;

  // 2. Fetch up to 5 job URLs for domain resolution
  let { rows: jobRows } = await pool.query<{ apply_url: string | null; url: string | null }>(
    `SELECT apply_url, url FROM jobs
     WHERE company_key(company) = $1 AND status = 'active' AND is_flagged = false
     ORDER BY posted_at DESC NULLS LAST, created_at DESC
     LIMIT 5`,
    [companyKey]
  );
  if (jobRows.length === 0 && companyKey !== cleanKey) {
    const { rows: retryRows } = await pool.query<{ apply_url: string | null; url: string | null }>(
      `SELECT apply_url, url FROM jobs
       WHERE company_key(company) = $1 AND status = 'active' AND is_flagged = false
       ORDER BY posted_at DESC NULLS LAST, created_at DESC
       LIMIT 5`,
      [cleanKey]
    );
    jobRows = retryRows;
  }

  const result = await resolveCompanyLogo(cleanKey, jobRows, seedDomain, {
    ...opts,
    sharedHostTracker: opts.tracker,
  });

  if (opts.write) {
    if (result.success && result.fetched && result.domain) {
      await pool.query(
        `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
         VALUES ($1, $2, $3, NOW(), FALSE)
         ON CONFLICT (company_key) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at, not_found = FALSE`,
        [cleanKey, result.fetched.contentType, result.fetched.bytes]
      ).catch(() => {});

      await pool.query(
        `INSERT INTO company_domains (company_key, domain, source)
         VALUES ($1, $2, $3)
         ON CONFLICT (company_key) DO UPDATE SET domain = EXCLUDED.domain, source = EXCLUDED.source
         WHERE company_domains.source NOT IN ('manual', 'curated')`,
        [cleanKey, result.domain, result.source || 'direct']
      ).catch(() => {});
    } else if (result.reason !== 'shared_host') {
      // Do not store if it failed because it is a shared host!
      await pool.query(
        `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
         VALUES ($1, NULL, NULL, NOW(), TRUE)
         ON CONFLICT (company_key) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, not_found = TRUE, bytes = NULL, content_type = NULL`,
        [cleanKey]
      ).catch(() => {});
    }
  }

  return { success: result.success, reason: result.reason, domain: result.domain, source: result.source };
}

/**
 * Re-checks chunk pairs for any domain shared by >3 companies.
 * Deletes any company_domains/company_logos rows written for shared domains.
 */
export async function cleanupChunkSharedDomains(
  chunkPairs: Array<{ company: string; domain: string }>,
  write: boolean,
  tracker?: SharedHostTracker
): Promise<Array<{ domain: string; deletedCompanies: string[] }>> {
  const domainToCompanies = new Map<string, string[]>();
  for (const p of chunkPairs) {
    const d = p.domain.toLowerCase().trim();
    const list = domainToCompanies.get(d) || [];
    list.push(p.company);
    domainToCompanies.set(d, list);
  }

  const cleaned: Array<{ domain: string; deletedCompanies: string[] }> = [];

  for (const [domain, companies] of domainToCompanies.entries()) {
    let isShared = companies.length > 3 || (tracker ? tracker.sharedHosts.has(domain) : false);

    if (!isShared) {
      const { rows } = await pool.query<{ count: string }>(
        `SELECT count(DISTINCT company_key)::int as count FROM company_domains WHERE lower(trim(domain)) = $1`,
        [domain]
      ).catch(() => ({ rows: [{ count: '0' }] }));
      const dbCount = parseInt(rows[0]?.count || '0', 10);
      if (dbCount > 3) isShared = true;
    }

    if (isShared) {
      console.warn(`[shared_host_cleanup] Domain '${domain}' is shared by >3 companies. Cleaning up rows...`);
      if (write) {
        for (const comp of companies) {
          await pool.query(`DELETE FROM company_domains WHERE company_key = $1 AND domain = $2`, [comp, domain]).catch(() => {});
          await pool.query(`DELETE FROM company_logos WHERE company_key = $1`, [comp]).catch(() => {});
        }
      }
      cleaned.push({ domain, deletedCompanies: companies });
    }
  }

  return cleaned;
}

/**
 * Idempotently seed bundled web logos from ~/career-agent-web.
 */
export async function seedBundledLogos(opts: {
  write: boolean;
  verbose?: boolean;
  logosJsonPath?: string;
  logosDirPath?: string;
}): Promise<{ total: number; seeded: number; errors: number }> {
  const jsonPath =
    opts.logosJsonPath ||
    path.resolve(process.cwd(), '../career-agent-web/src/data/logos.json');
  const dirPath =
    opts.logosDirPath ||
    path.resolve(process.cwd(), '../career-agent-web/public/logos');

  const resolvedJsonPath = fs.existsSync(jsonPath)
    ? jsonPath
    : '~/career-agent-web/src/data/logos.json';
  const resolvedDirPath = fs.existsSync(dirPath)
    ? dirPath
    : '~/career-agent-web/public/logos';

  if (!fs.existsSync(resolvedJsonPath)) {
    throw new Error(`logos.json not found at ${resolvedJsonPath}`);
  }

  const raw = fs.readFileSync(resolvedJsonPath, 'utf8');
  const mapping: Record<string, string> = JSON.parse(raw);
  const entries = Object.entries(mapping);

  let seeded = 0;
  let errors = 0;

  for (const [companyName, fileName] of entries) {
    const key = normalizeCompanyKey(companyName);
    const filePath = path.join(resolvedDirPath, fileName);
    if (!fs.existsSync(filePath)) {
      if (opts.verbose) console.warn(`Missing logo file: ${filePath}`);
      errors++;
      continue;
    }

    const fileBytes = fs.readFileSync(filePath);
    if (!isValidImage(fileBytes, 'image/png')) {
      errors++;
      continue;
    }

    // Derive domain: check DOMAIN_OVERRIDES or parse filename (accenture-com.png -> accenture.com)
    let domain = DOMAIN_OVERRIDES[key];
    if (!domain) {
      domain = fileName.replace(/\.png$/i, '').replace(/-([a-z0-9]+)$/i, '.$1');
    }

    if (opts.write) {
      try {
        await pool.query(
          `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
           VALUES ($1, 'image/png', $2, NOW(), FALSE)
           ON CONFLICT (company_key) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at, not_found = FALSE`,
          [key, fileBytes]
        );

        await pool.query(
          `INSERT INTO company_domains (company_key, domain, source)
           VALUES ($1, $2, 'bundled')
           ON CONFLICT (company_key) DO UPDATE SET domain = EXCLUDED.domain, source = EXCLUDED.source
           WHERE company_domains.source NOT IN ('manual', 'curated')`,
          [key, domain]
        );
        seeded++;
      } catch (err: any) {
        errors++;
        if (opts.verbose) console.error(`Error seeding ${key}: ${err.message}`);
      }
    } else {
      seeded++;
    }
  }

  return { total: entries.length, seeded, errors };
}

export async function main() {
  const cliArgs = parseArgs(process.argv.slice(2));

  console.log('============================================================');
  console.log('                CareerAgent Logo Prefetcher                 ');
  console.log('============================================================');
  console.log(`Mode:            ${cliArgs.write ? 'WRITE (persisting to DB)' : 'DRY RUN (no DB writes)'}`);
  console.log(`Concurrency:     ${cliArgs.concurrency} workers`);
  console.log(`Rate limit:      ${cliArgs.rateLimitPerSec} req/sec (Google: <=2 req/s)`);
  console.log(`Limit:           ${cliArgs.limit > 0 ? cliArgs.limit : 'unlimited'}`);
  console.log(`Offset:          ${cliArgs.offset}`);
  console.log(`Sampling:        ${cliArgs.random ? 'RANDOM SAMPLE' : 'TOP JOB COUNT'}`);
  console.log('------------------------------------------------------------');

  if (cliArgs.seedBundled) {
    console.log('Seeding bundled web logos from career-agent-web...');
    const seedResult = await seedBundledLogos({
      write: cliArgs.write,
      verbose: cliArgs.verbose,
    });
    console.log(`Bundled logos: total ${seedResult.total}, seeded ${seedResult.seeded}, errors ${seedResult.errors}`);
    if (cliArgs.limit === 0 && !cliArgs.random) {
      console.log('Done with seed-bundled.');
      await pool.end();
      return;
    }
  }

  console.log('Querying candidate companies (>=3 active jobs, not fresh in company_logos)...');
  const candidates = await selectEligibleCompanies(cliArgs.limit, cliArgs.offset, cliArgs.random);
  console.log(`Selected ${candidates.length} candidate companies.`);

  if (candidates.length === 0) {
    console.log('No eligible companies found to process.');
    await pool.end();
    return;
  }

  const globalLimiter = new GlobalRateLimiter(cliArgs.rateLimitPerSec);
  const googleLimiter = new GlobalRateLimiter(2); // <= 2 req/s to Google
  const hostLimiter = new HostPolitenessLimiter(500);

  // Wrapped fetch enforcing global rate limiting, Google rate limiting, and per-host politeness
  const politeFetch: typeof fetch = async (url, init) => {
    await globalLimiter.acquire();
    let host: string;
    try {
      host = new URL(String(url)).hostname;
    } catch {
      return await globalThis.fetch(url, init);
    }

    if (host.includes('google.com') || host.includes('gstatic.com')) {
      await googleLimiter.acquire();
    }

    return await hostLimiter.runWithHost(host, () => globalThis.fetch(url, init));
  };

  // Setup shared host tracker
  const getDbDomainClaimants = async (domain: string): Promise<number> => {
    const { rows } = await pool.query<{ count: string }>(
      `SELECT count(DISTINCT company_key)::int as count FROM company_domains WHERE lower(trim(domain)) = $1`,
      [domain.toLowerCase().trim()]
    ).catch(() => ({ rows: [{ count: '0' }] }));
    return parseInt(rows[0]?.count || '0', 10);
  };

  const { rows: sharedRows } = await pool.query<{ domain: string }>(
    `SELECT lower(trim(domain)) AS domain
     FROM company_domains
     GROUP BY lower(trim(domain))
     HAVING count(DISTINCT company_key) > 3`
  ).catch(() => ({ rows: [] }));
  const initialShared = new Set<string>(sharedRows.map((r) => r.domain));
  const tracker = new SharedHostTracker(getDbDomainClaimants, initialShared);

  const stats: PrefetchStats = {
    total: candidates.length,
    hits: 0,
    sources: {
      direct: 0,
      google: 0,
    },
    failures: {
      no_domain: 0,
      ats_only: 0,
      fetch_failed: 0,
      not_image: 0,
      shared_host: 0,
      generic_name: 0,
    },
  };

  const sampledPairs: Array<{ company: string; domain: string; source: string }> = [];
  const successfulChunkPairs: Array<{ company: string; domain: string }> = [];

  let processedCount = 0;
  const startTime = Date.now();

  // Worker pool for bounded concurrency
  let candidateIndex = 0;
  const workers = Array.from({ length: cliArgs.concurrency }, async (_, workerId) => {
    while (candidateIndex < candidates.length) {
      const idx = candidateIndex++;
      const candidate = candidates[idx];
      const key = candidate.company_key;

      try {
        const result = await processCompany(key, {
          fetchFn: politeFetch,
          write: cliArgs.write,
          verbose: cliArgs.verbose,
          tracker,
        });

        if (result.success && result.domain) {
          stats.hits++;
          if (result.source === 'google') {
            stats.sources.google++;
          } else {
            stats.sources.direct++;
          }
          successfulChunkPairs.push({ company: cleanCompanyName(key), domain: result.domain });
          if (sampledPairs.length < 50) {
            sampledPairs.push({ company: key, domain: result.domain, source: result.source || 'direct' });
          }
        } else if (result.reason) {
          stats.failures[result.reason]++;
        }
      } catch (err: any) {
        stats.failures.fetch_failed++;
        if (cliArgs.verbose) {
          console.error(`[${key}] Unexpected error: ${err.message}`);
        }
      }

      processedCount++;
      if (processedCount % 10 === 0 || processedCount === candidates.length) {
        const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
        const hitRate = ((stats.hits / processedCount) * 100).toFixed(1);
        process.stdout.write(
          `\rProgress: ${processedCount}/${candidates.length} (${((processedCount / candidates.length) * 100).toFixed(0)}%) | Hits: ${stats.hits} (${hitRate}%) [direct: ${stats.sources.direct}, google: ${stats.sources.google}] | Elapsed: ${elapsedSec}s`
        );
      }
    }
  });

  await Promise.all(workers);
  process.stdout.write('\n\n');

  // Step (4): Re-check pairs of this chunk for any domain shared by >3 companies
  const cleanedShared = await cleanupChunkSharedDomains(successfulChunkPairs, cliArgs.write, tracker);
  if (cleanedShared.length > 0) {
    console.log(`[shared_host_cleanup] Removed shared hosts written during run:`);
    for (const c of cleanedShared) {
      console.log(`  - Domain: ${c.domain} (${c.deletedCompanies.length} companies: ${c.deletedCompanies.slice(0, 5).join(', ')}${c.deletedCompanies.length > 5 ? '...' : ''})`);
      stats.hits -= c.deletedCompanies.length;
      stats.failures.shared_host += c.deletedCompanies.length;
    }
  }

  // Print final summary report
  const elapsedTotal = ((Date.now() - startTime) / 1000).toFixed(1);
  const totalProcessed = processedCount;
  const hitRate = totalProcessed > 0 ? ((stats.hits / totalProcessed) * 100).toFixed(1) : '0.0';
  const totalFailures = totalProcessed - stats.hits;

  const pctOfTotal = (n: number) => (totalProcessed > 0 ? ((n / totalProcessed) * 100).toFixed(1) : '0.0');
  const pctOfFailures = (n: number) => (totalFailures > 0 ? ((n / totalFailures) * 100).toFixed(1) : '0.0');

  console.log('============================================================');
  console.log('              Logo Prefetch Summary Report                  ');
  console.log('============================================================');
  console.log(`Execution Mode:    ${cliArgs.write ? 'WRITE (persisted to DB)' : 'DRY RUN (no DB writes)'}`);
  console.log(`Total Candidates:  ${totalProcessed}`);
  console.log(`Time Elapsed:      ${elapsedTotal}s`);
  console.log(`Hits (Found):      ${stats.hits} (${hitRate}%)`);
  console.log(`  - Direct source: ${stats.sources.direct}`);
  console.log(`  - Google source: ${stats.sources.google}`);
  console.log(`Failures:          ${totalFailures} (${(100 - parseFloat(hitRate)).toFixed(1)}%)`);
  console.log('------------------------------------------------------------');
  console.log('Failure Reason Breakdown:');
  console.log(`  - ats_only:      ${stats.failures.ats_only.toString().padStart(5)} (${pctOfFailures(stats.failures.ats_only).padStart(5)}% of failures, ${pctOfTotal(stats.failures.ats_only).padStart(5)}% of total)`);
  console.log(`  - no_domain:     ${stats.failures.no_domain.toString().padStart(5)} (${pctOfFailures(stats.failures.no_domain).padStart(5)}% of failures, ${pctOfTotal(stats.failures.no_domain).padStart(5)}% of total)`);
  console.log(`  - fetch_failed:  ${stats.failures.fetch_failed.toString().padStart(5)} (${pctOfFailures(stats.failures.fetch_failed).padStart(5)}% of failures, ${pctOfTotal(stats.failures.fetch_failed).padStart(5)}% of total)`);
  console.log(`  - not_image:     ${stats.failures.not_image.toString().padStart(5)} (${pctOfFailures(stats.failures.not_image).padStart(5)}% of failures, ${pctOfTotal(stats.failures.not_image).padStart(5)}% of total)`);
  console.log(`  - shared_host:   ${stats.failures.shared_host.toString().padStart(5)} (${pctOfFailures(stats.failures.shared_host).padStart(5)}% of failures, ${pctOfTotal(stats.failures.shared_host).padStart(5)}% of total)`);
  console.log(`  - generic_name:  ${stats.failures.generic_name.toString().padStart(5)} (${pctOfFailures(stats.failures.generic_name).padStart(5)}% of failures, ${pctOfTotal(stats.failures.generic_name).padStart(5)}% of total)`);
  console.log('------------------------------------------------------------');
  console.log('Sampled (Company, Domain, Source) Pairs:');
  sampledPairs.slice(0, 25).forEach((p, idx) => {
    console.log(`  ${(idx + 1).toString().padStart(2)}. ${p.company.padEnd(25)} -> ${p.domain.padEnd(25)} [${p.source}]`);
  });
  console.log('============================================================');

  await pool.end();
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error('Fatal error in prefetch-logos:', err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
}
