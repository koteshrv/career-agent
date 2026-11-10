/**
 * scripts/prefetch-logos.ts
 *
 * One-off logo prefetcher for companies with >= 3 active, non-flagged jobs.
 *
 * Features:
 * - Selects companies with >=3 active, non-flagged jobs, ordered by job count desc.
 * - Skips companies already fresh in company_logos (30-day TTL).
 * - Reuses exported domain-resolution + SSRF-guarded fetch code from src/logos.ts.
 * - Bounded worker concurrency (<= 8).
 * - Global rate limiter (token bucket / interval).
 * - Per-host politeness (1 request at a time per host, polite spacing).
 * - Resumable via DB cache skip and --offset flag.
 * - Flags:
 *     --limit N      Process at most N companies.
 *     --dry-run      No DB writes; reports hit rate and failure breakdown.
 *     --write        Persist fetched logos and negative cache to company_logos.
 *     --concurrency  Max concurrent workers (1-8, default 8).
 *     --rate         Max global requests per second (default 10).
 *     --offset N     Skip N candidates (for batching/resuming).
 *     --verbose      Print per-company resolution details.
 *
 * Run:
 *   npx tsx scripts/prefetch-logos.ts --dry-run --limit 200
 *   npx tsx scripts/prefetch-logos.ts --write --limit 500
 */

import { pool } from '../src/db';
import {
  fetchLogoForDomain,
  isAtsOrAggregatorHost,
  resolveDomainCandidates,
  type FetchLogoDiagnostic,
  type FetchLogoOptions,
} from '../src/logos';

export interface CliArgs {
  limit: number;
  dryRun: boolean;
  write: boolean;
  concurrency: number;
  rateLimitPerSec: number;
  offset: number;
  verbose: boolean;
}

export function parseArgs(args: string[]): CliArgs {
  let limit = 0; // 0 = unlimited
  let dryRun = false;
  let write = false;
  let concurrency = 8;
  let rateLimitPerSec = 10;
  let offset = 0;
  let verbose = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--limit') {
      limit = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--limit=')) {
      limit = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--write') {
      write = true;
    } else if (arg === '--concurrency') {
      concurrency = parseInt(args[++i] || '8', 10);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--rate') {
      rateLimitPerSec = parseInt(args[++i] || '10', 10);
    } else if (arg.startsWith('--rate=')) {
      rateLimitPerSec = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--offset') {
      offset = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--offset=')) {
      offset = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: npx tsx scripts/prefetch-logos.ts [options]
Options:
  --dry-run          Run without writing to DB (default)
  --write            Write results to company_logos
  --limit N          Limit candidate companies to process (0 = all)
  --offset N         Skip first N candidate companies
  --concurrency N    Worker concurrency (1-8, default 8)
  --rate N           Max outbound HTTP requests per second (default 10)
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

  // Bounded concurrency (<= 8)
  if (Number.isNaN(concurrency)) {
    concurrency = 8;
  } else {
    concurrency = Math.max(1, Math.min(8, concurrency));
  }
  rateLimitPerSec = Math.max(1, rateLimitPerSec || 10);

  return { limit, dryRun, write, concurrency, rateLimitPerSec, offset, verbose };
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

export type FailureReason = 'no_domain' | 'ats_only' | 'fetch_failed' | 'not_image';

export interface CompanyCandidate {
  company_key: string;
  job_count: number;
}

export interface PrefetchStats {
  total: number;
  hits: number;
  failures: {
    no_domain: number;
    ats_only: number;
    fetch_failed: number;
    not_image: number;
  };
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
  } = {}
): Promise<{
  success: boolean;
  reason?: FailureReason;
  domain?: string;
  fetched?: { contentType: string; bytes: Buffer };
}> {
  const domainCandidates = resolveDomainCandidates(companyKey, jobRows, seedDomain);

  // Failure analysis when no candidates exist
  if (domainCandidates.length === 0) {
    const rawUrls = jobRows.flatMap((r) => [r.apply_url, r.url]).filter(Boolean) as string[];
    const failureReason = classifyFailureWithoutCandidates(rawUrls);

    if (opts.verbose) {
      console.log(`[${companyKey}] FAILED: ${failureReason} (candidates: 0, jobUrls: ${rawUrls.length})`);
    }

    return { success: false, reason: failureReason };
  }

  // Attempt outbound fetch for each candidate domain under SSRF guard
  let sawNotImage = false;

  for (const dom of domainCandidates) {
    const diagnostics: FetchLogoDiagnostic[] = [];
    const fetchOpts: FetchLogoOptions = {
      fetchFn: opts.fetchFn,
      assertSafeHost: opts.assertSafeHost,
      onDiagnostic: (d) => {
        diagnostics.push(d);
        if (d.reason === 'not_image') sawNotImage = true;
      },
    };

    const fetched = await fetchLogoForDomain(dom, fetchOpts);
    if (fetched) {
      if (opts.verbose) {
        console.log(`[${companyKey}] HIT: ${dom} (${fetched.contentType}, ${fetched.bytes.length} bytes)`);
      }
      return { success: true, domain: dom, fetched };
    }
  }

  // Candidates existed but none yielded a valid logo
  const failureReason: FailureReason = sawNotImage ? 'not_image' : 'fetch_failed';

  if (opts.verbose) {
    console.log(`[${companyKey}] FAILED: ${failureReason} (candidates: ${domainCandidates.join(', ')})`);
  }

  return { success: false, reason: failureReason };
}

export async function selectEligibleCompanies(
  limit: number = 0,
  offset: number = 0
): Promise<CompanyCandidate[]> {
  // Select companies with >= 3 active non-flagged jobs, skipping ones already fresh in company_logos (< 30 days)
  let sql = `
    SELECT lower(trim(j.company)) AS company_key, count(*)::int AS job_count
    FROM jobs j
    LEFT JOIN company_logos cl ON cl.company_key = lower(trim(j.company))
      AND cl.fetched_at > NOW() - INTERVAL '30 days'
    WHERE j.status = 'active'
      AND j.is_flagged = false
      AND cl.company_key IS NULL
    GROUP BY lower(trim(j.company))
    HAVING count(*) >= 3
    ORDER BY job_count DESC
  `;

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
  return rows;
}

export async function processCompany(
  companyKey: string,
  opts: {
    fetchFn?: typeof fetch;
    write: boolean;
    verbose?: boolean;
  }
): Promise<{ success: boolean; reason?: FailureReason; domain?: string }> {
  // 1. Check company_domains override first
  const { rows: domainRows } = await pool.query<{ domain: string }>(
    `SELECT domain FROM company_domains WHERE company_key = $1`,
    [companyKey]
  ).catch(() => ({ rows: [] }));
  const seedDomain = domainRows[0]?.domain;

  // 2. Fetch up to 5 job URLs for domain resolution
  const { rows: jobRows } = await pool.query<{ apply_url: string | null; url: string | null }>(
    `SELECT apply_url, url FROM jobs
     WHERE LOWER(TRIM(company)) = $1 AND status = 'active' AND is_flagged = false
     ORDER BY posted_at DESC NULLS LAST, created_at DESC
     LIMIT 5`,
    [companyKey]
  );

  const result = await resolveCompanyLogo(companyKey, jobRows, seedDomain, opts);

  if (opts.write) {
    if (result.success && result.fetched && result.domain) {
      await pool.query(
        `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
         VALUES ($1, $2, $3, NOW(), FALSE)
         ON CONFLICT (company_key) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at, not_found = FALSE`,
        [companyKey, result.fetched.contentType, result.fetched.bytes]
      ).catch(() => {});

      await pool.query(
        `INSERT INTO company_domains (company_key, domain, source)
         VALUES ($1, $2, 'prefetch')
         ON CONFLICT (company_key) DO NOTHING`,
        [companyKey, result.domain]
      ).catch(() => {});
    } else {
      await pool.query(
        `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
         VALUES ($1, NULL, NULL, NOW(), TRUE)
         ON CONFLICT (company_key) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, not_found = TRUE, bytes = NULL, content_type = NULL`,
        [companyKey]
      ).catch(() => {});
    }
  }

  return { success: result.success, reason: result.reason, domain: result.domain };
}

export async function main() {
  const cliArgs = parseArgs(process.argv.slice(2));

  console.log('============================================================');
  console.log('                CareerAgent Logo Prefetcher                 ');
  console.log('============================================================');
  console.log(`Mode:            ${cliArgs.write ? 'WRITE (persisting to DB)' : 'DRY RUN (no DB writes)'}`);
  console.log(`Concurrency:     ${cliArgs.concurrency} workers`);
  console.log(`Rate limit:      ${cliArgs.rateLimitPerSec} req/sec`);
  console.log(`Limit:           ${cliArgs.limit > 0 ? cliArgs.limit : 'unlimited'}`);
  console.log(`Offset:          ${cliArgs.offset}`);
  console.log('------------------------------------------------------------');

  console.log('Querying candidate companies (>=3 active jobs, not fresh in company_logos)...');
  const candidates = await selectEligibleCompanies(cliArgs.limit, cliArgs.offset);
  console.log(`Selected ${candidates.length} candidate companies.`);

  if (candidates.length === 0) {
    console.log('No eligible companies found to process.');
    await pool.end();
    return;
  }

  const globalLimiter = new GlobalRateLimiter(cliArgs.rateLimitPerSec);
  const hostLimiter = new HostPolitenessLimiter(500);

  // Wrapped fetch that enforces global rate limiting and per-host politeness
  const politeFetch: typeof fetch = async (url, init) => {
    await globalLimiter.acquire();
    let host: string;
    try {
      host = new URL(String(url)).hostname;
    } catch {
      return await globalThis.fetch(url, init);
    }
    return await hostLimiter.runWithHost(host, () => globalThis.fetch(url, init));
  };

  const stats: PrefetchStats = {
    total: candidates.length,
    hits: 0,
    failures: {
      no_domain: 0,
      ats_only: 0,
      fetch_failed: 0,
      not_image: 0,
    },
  };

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
        });

        if (result.success) {
          stats.hits++;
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
      if (processedCount % 20 === 0 || processedCount === candidates.length) {
        const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
        const hitRate = ((stats.hits / processedCount) * 100).toFixed(1);
        process.stdout.write(
          `\rProgress: ${processedCount}/${candidates.length} (${((processedCount / candidates.length) * 100).toFixed(0)}%) | Hits: ${stats.hits} (${hitRate}%) | Elapsed: ${elapsedSec}s`
        );
      }
    }
  });

  await Promise.all(workers);
  process.stdout.write('\n\n');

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
  console.log(`Failures:          ${totalFailures} (${(100 - parseFloat(hitRate)).toFixed(1)}%)`);
  console.log('------------------------------------------------------------');
  console.log('Failure Reason Breakdown:');
  console.log(`  - ats_only:      ${stats.failures.ats_only.toString().padStart(5)} (${pctOfFailures(stats.failures.ats_only).padStart(5)}% of failures, ${pctOfTotal(stats.failures.ats_only).padStart(5)}% of total)`);
  console.log(`  - no_domain:     ${stats.failures.no_domain.toString().padStart(5)} (${pctOfFailures(stats.failures.no_domain).padStart(5)}% of failures, ${pctOfTotal(stats.failures.no_domain).padStart(5)}% of total)`);
  console.log(`  - fetch_failed:  ${stats.failures.fetch_failed.toString().padStart(5)} (${pctOfFailures(stats.failures.fetch_failed).padStart(5)}% of failures, ${pctOfTotal(stats.failures.fetch_failed).padStart(5)}% of total)`);
  console.log(`  - not_image:     ${stats.failures.not_image.toString().padStart(5)} (${pctOfFailures(stats.failures.not_image).padStart(5)}% of failures, ${pctOfTotal(stats.failures.not_image).padStart(5)}% of total)`);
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
