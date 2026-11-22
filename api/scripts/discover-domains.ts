/**
 * scripts/discover-domains.ts
 *
 * Discovers real company domains for companies with >=3 active jobs that currently have only ATS/job-board URLs.
 * Combines internal data mining (apply emails, about links, description URLs, structured metadata)
 * with public ATS board endpoints (Workable, Teamtailor, Personio, Recruitee), guarded by
 * homepage title/meta validation and overclaiming guards.
 *
 * Usage:
 *   npx tsx scripts/discover-domains.ts [--dry-run] [--limit N] [--sample-file <path>]
 *   npx tsx scripts/discover-domains.ts --write [--limit N]
 *
 * Options:
 *   --dry-run          Preview discoveries without modifying the database (default).
 *   --write            Persist discovered (company_key -> domain, source) via INSERT ON CONFLICT DO NOTHING.
 *   --sample-file      Run on a pre-generated sample JSON file (e.g. ./scratch/ats-sample-200.json).
 *   --limit N          Limit candidate companies to process (0 = all).
 *   --offset N         Skip first N candidate companies.
 *   --random           Sample randomly from candidates.
 *   --concurrency N    Worker concurrency (1-8, default 4).
 *   --rate N           Max outbound HTTP requests per second (default 4).
 *   --skip-validation  Skip outbound homepage title matching guard.
 *   --verbose, -v      Print per-company resolution details.
 */

import fs from 'fs';
import { pool } from '../src/db';
import { companyKey } from '../src/companyName';
import {
  domainLooksLikeCompany,
  fetchHomepageMeta,
  looselyMatchesCompany,
  type FetchLogoOptions,
} from '../src/logos';
import {
  cleanDomain,
  extractSignalsFromJob,
  extractWorkableSubdomain,
  findOverclaimedDomains,
  rankDomainCandidates,
  validateDomainMatch,
  type DomainSignalStats,
} from '../src/domainDiscovery';

export interface CliArgs {
  dryRun: boolean;
  write: boolean;
  sampleFile?: string;
  limit: number;
  offset: number;
  random: boolean;
  concurrency: number;
  rateLimitPerSec: number;
  skipValidation: boolean;
  verbose: boolean;
}

export function parseArgs(args: string[]): CliArgs {
  let dryRun = false;
  let write = false;
  let sampleFile: string | undefined;
  let limit = 0;
  let offset = 0;
  let random = false;
  let concurrency = 4;
  let rateLimitPerSec = 4;
  let skipValidation = false;
  let verbose = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--write') {
      write = true;
    } else if (arg === '--sample-file') {
      sampleFile = args[++i];
    } else if (arg.startsWith('--sample-file=')) {
      sampleFile = arg.split('=')[1];
    } else if (arg === '--limit') {
      limit = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--limit=')) {
      limit = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--offset') {
      offset = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--offset=')) {
      offset = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--random') {
      random = true;
    } else if (arg === '--concurrency') {
      concurrency = parseInt(args[++i] || '4', 10);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--rate') {
      rateLimitPerSec = parseInt(args[++i] || '4', 10);
    } else if (arg.startsWith('--rate=')) {
      rateLimitPerSec = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--skip-validation') {
      skipValidation = true;
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: npx tsx scripts/discover-domains.ts [options]
Options:
  --dry-run          Simulate without writing to DB (default)
  --write            Write results to company_domains table
  --sample-file F    Process JSON sample file instead of DB query
  --limit N          Limit candidate companies to process
  --offset N         Skip first N candidate companies
  --random           Sample randomly across eligible companies
  --concurrency N    Worker concurrency (1-8, default 4)
  --rate N           Max outbound HTTP requests per second (default 4)
  --skip-validation  Skip outbound homepage title validation
  --verbose, -v      Print per-company resolution details
`);
      process.exit(0);
    }
  }

  if (!write && !dryRun) {
    dryRun = true;
  }
  if (write && dryRun) {
    console.error('Cannot specify both --write and --dry-run. Pick one.');
    process.exit(1);
  }

  concurrency = Math.max(1, Math.min(8, Number.isNaN(concurrency) ? 4 : concurrency));
  rateLimitPerSec = Math.max(1, rateLimitPerSec || 4);

  return { dryRun, write, sampleFile, limit, offset, random, concurrency, rateLimitPerSec, skipValidation, verbose };
}

export class RateLimiter {
  private lastTime = 0;
  private minIntervalMs: number;

  constructor(requestsPerSecond: number) {
    this.minIntervalMs = Math.ceil(1000 / requestsPerSecond);
  }

  async acquire(): Promise<void> {
    const now = Date.now();
    const target = Math.max(now, this.lastTime + this.minIntervalMs);
    const delay = target - now;
    this.lastTime = target;
    if (delay > 0) {
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

export interface CandidateDiscovery {
  company_key: string;
  domain: string;
  source: string;
  confidence: 'high' | 'medium' | 'low';
}

/**
 * Checks ATS public endpoints for company website.
 */
export async function discoverFromAtsEndpoints(
  sampleUrls: string[],
  atsProviders: string[],
  rateLimiter?: RateLimiter
): Promise<{ domain: string; source: string } | null> {
  // 1. Workable
  if (atsProviders.includes('workable')) {
    for (const rawUrl of sampleUrls) {
      const directSubdomain = extractWorkableSubdomain(rawUrl);
      let subdomain = directSubdomain;

      if (!subdomain) {
        try {
          const parsed = new URL(rawUrl);
          if (parsed.hostname.includes('workable.com') && parsed.pathname.startsWith('/j/')) {
            if (rateLimiter) await rateLimiter.acquire();
            const headRes = await fetch(rawUrl, { method: 'GET', redirect: 'manual' }).catch(() => null);
            const loc = headRes?.headers.get('location');
            if (loc) {
              const m = loc.match(/^\/([a-zA-Z0-9_-]+)\/j\//);
              if (m) subdomain = m[1];
            }
          }
        } catch {}
      }

      if (subdomain) {
        if (rateLimiter) await rateLimiter.acquire();
        const res = await fetch(`https://apply.workable.com/api/v1/accounts/${subdomain}`).catch(() => null);
        if (res && res.status === 200) {
          const data: any = await res.json().catch(() => null);
          if (data?.url) {
            const dom = cleanDomain(data.url);
            if (dom) return { domain: dom, source: 'discovered:ats_workable' };
          }
        }
      }
    }
  }

  // 2. Teamtailor
  if (atsProviders.includes('teamtailor')) {
    for (const rawUrl of sampleUrls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('teamtailor.com')) continue;
        if (rateLimiter) await rateLimiter.acquire();
        const res = await fetch(`https://${parsed.hostname}/`).catch(() => null);
        if (res && res.status === 200) {
          const html = await res.text();
          const matches = html.matchAll(/href="(https?:\/\/[^"]+)"/g);
          for (const m of matches) {
            const dom = cleanDomain(m[1]);
            if (dom && !dom.includes('teamtailor')) {
              return { domain: dom, source: 'discovered:ats_teamtailor' };
            }
          }
        }
      } catch {}
    }
  }

  // 3. Personio
  if (atsProviders.includes('personio')) {
    for (const rawUrl of sampleUrls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('personio.')) continue;
        if (rateLimiter) await rateLimiter.acquire();
        const res = await fetch(`https://${parsed.hostname}/`).catch(() => null);
        if (res && res.status === 200) {
          const html = await res.text();
          const matches = html.matchAll(/href="(https?:\/\/[^"]+)"/g);
          for (const m of matches) {
            const dom = cleanDomain(m[1]);
            if (dom && !dom.includes('personio')) {
              return { domain: dom, source: 'discovered:ats_personio' };
            }
          }
        }
      } catch {}
    }
  }

  // 4. Recruitee
  if (atsProviders.includes('recruitee')) {
    for (const rawUrl of sampleUrls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('recruitee.com')) continue;
        if (rateLimiter) await rateLimiter.acquire();
        const res = await fetch(`https://${parsed.hostname}/`).catch(() => null);
        if (res && res.status === 200) {
          const html = await res.text();
          const matches = html.matchAll(/href="(https?:\/\/[^"]+)"/g);
          for (const m of matches) {
            const dom = cleanDomain(m[1]);
            if (dom && !dom.includes('recruitee')) {
              return { domain: dom, source: 'discovered:ats_recruitee' };
            }
          }
        }
      } catch {}
    }
  }

  return null;
}

/**
 * Mines domain signals from job descriptions, emails, markdown links, and metadata.
 */
export async function discoverFromJobPostings(
  companyKey: string
): Promise<{ domain: string; source: string; confidence: 'high' | 'medium' | 'low'; frequency: number } | null> {
  const { rows } = await pool.query<{
    raw_description: string | null;
    cleaned_description: string | null;
    structured_metadata: any;
  }>(
    `SELECT raw_description, cleaned_description, structured_metadata
     FROM jobs
     WHERE lower(trim(company)) = $1 AND status = 'active' AND is_flagged = false
     ORDER BY posted_at DESC NULLS LAST, created_at DESC
     LIMIT 10`,
    [companyKey]
  );

  if (rows.length === 0) return null;

  const domainCounts = new Map<string, DomainSignalStats>();

  for (const job of rows) {
    const signals = extractSignalsFromJob(job);
    const uniqueInJob = new Set<string>();

    for (const d of signals.aboutLinks) {
      uniqueInJob.add(d);
      const cur = domainCounts.get(d) || { count: 0, about: 0, email: 0, desc: 0, meta: 0 };
      cur.about++;
      domainCounts.set(d, cur);
    }
    for (const d of signals.applyEmails) {
      uniqueInJob.add(d);
      const cur = domainCounts.get(d) || { count: 0, about: 0, email: 0, desc: 0, meta: 0 };
      cur.email++;
      domainCounts.set(d, cur);
    }
    for (const d of signals.metadataUrls) {
      uniqueInJob.add(d);
      const cur = domainCounts.get(d) || { count: 0, about: 0, email: 0, desc: 0, meta: 0 };
      cur.meta++;
      domainCounts.set(d, cur);
    }
    for (const d of signals.descriptionUrls) {
      uniqueInJob.add(d);
      const cur = domainCounts.get(d) || { count: 0, about: 0, email: 0, desc: 0, meta: 0 };
      cur.desc++;
      domainCounts.set(d, cur);
    }

    for (const d of uniqueInJob) {
      const cur = domainCounts.get(d)!;
      cur.count++;
    }
  }

  return rankDomainCandidates(domainCounts);
}

export async function processCompanyDiscovery(
  comp: {
    company_key: string;
    sample_urls: string[];
    sample_apply_urls: string[];
    ats_providers: string[];
  },
  rateLimiter?: RateLimiter
): Promise<CandidateDiscovery | null> {
  const allUrls = [...comp.sample_urls, ...comp.sample_apply_urls].filter(Boolean);

  // 1. Try ATS endpoints first
  const atsResult = await discoverFromAtsEndpoints(allUrls, comp.ats_providers, rateLimiter);
  if (atsResult) {
    return {
      company_key: comp.company_key,
      domain: atsResult.domain,
      source: atsResult.source,
      confidence: 'high',
    };
  }

  // 2. Try mining internal job data
  const jobResult = await discoverFromJobPostings(comp.company_key);
  if (jobResult) {
    return {
      company_key: comp.company_key,
      domain: jobResult.domain,
      source: jobResult.source,
      confidence: jobResult.confidence,
    };
  }

  return null;
}

export async function main() {
  const args = parseArgs(process.argv.slice(2));

  console.log('=== CareerAgent ATS Domain Discovery ===');
  console.log(`Mode: ${args.write ? 'WRITE (INSERT ON CONFLICT DO NOTHING)' : 'DRY-RUN (read-only)'}`);
  console.log(`Concurrency: ${args.concurrency}, Rate limit: ${args.rateLimitPerSec} req/s`);

  const rateLimiter = new RateLimiter(args.rateLimitPerSec);

  let companies: Array<{
    company_key: string;
    job_count: number;
    sample_urls: string[];
    sample_apply_urls: string[];
    ats_providers: string[];
  }> = [];

  if (args.sampleFile) {
    console.log(`Reading sample companies from ${args.sampleFile}...`);
    companies = JSON.parse(fs.readFileSync(args.sampleFile, 'utf8'));
  } else {
    console.log('Querying ATS-only companies from database...');
    // Query companies with >= 3 active jobs that have no entry in company_domains
    let query = `
      SELECT lower(trim(j.company)) AS company_key, count(*)::int AS job_count
      FROM jobs j
      LEFT JOIN company_domains cd ON cd.company_key = lower(trim(j.company))
      WHERE j.status = 'active' AND j.is_flagged = false AND cd.company_key IS NULL
      GROUP BY lower(trim(j.company))
      HAVING count(*) >= 3
    `;
    if (args.random) query += ` ORDER BY random()`;
    else query += ` ORDER BY count(*) DESC`;

    const params: any[] = [];
    if (args.limit > 0) {
      params.push(args.limit);
      query += ` LIMIT $${params.length}`;
    }
    if (args.offset > 0) {
      params.push(args.offset);
      query += ` OFFSET $${params.length}`;
    }

    const { rows } = await pool.query<{ company_key: string; job_count: number }>(query, params);
    console.log(`Found ${rows.length} candidate companies.`);

    for (const r of rows) {
      const jRes = await pool.query<{ url: string; apply_url: string | null; ats_provider: string | null }>(
        `SELECT url, apply_url, ats_provider FROM jobs
         WHERE lower(trim(company)) = $1 AND status = 'active' AND is_flagged = false
         LIMIT 5`,
        [r.company_key]
      );
      companies.push({
        company_key: r.company_key,
        job_count: r.job_count,
        sample_urls: jRes.rows.map(j => j.url).filter(Boolean),
        sample_apply_urls: jRes.rows.map(j => j.apply_url).filter(Boolean) as string[],
        ats_providers: [...new Set(jRes.rows.map(j => j.ats_provider).filter(Boolean) as string[])],
      });
    }
  }

  if (args.limit > 0 && companies.length > args.limit) {
    companies = companies.slice(0, args.limit);
  }

  console.log(`Processing ${companies.length} companies...`);

  // Step 1: Discover candidate domains
  const candidates: CandidateDiscovery[] = [];
  for (let i = 0; i < companies.length; i++) {
    const comp = companies[i];
    const res = await processCompanyDiscovery(comp, rateLimiter);
    if (res) {
      candidates.push(res);
      if (args.verbose) {
        console.log(`[${comp.company_key}] Found candidate: ${res.domain} via ${res.source} (${res.confidence})`);
      }
    }
    if ((i + 1) % 25 === 0 || i + 1 === companies.length) {
      process.stdout.write(`Discovered candidates: ${candidates.length} / ${i + 1} processed...\r`);
    }
  }
  console.log(`\nCandidate discovery complete. Found ${candidates.length} initial candidates.`);

  // Step 2: Guard against overclaimed/shared domains (>3 companies)
  const pairList = candidates.map(c => ({ companyKey: c.company_key, domain: c.domain }));
  const overclaimed = findOverclaimedDomains(pairList, 3);
  if (overclaimed.size > 0) {
    console.log(`Rejecting ${overclaimed.size} shared/overclaimed domains (>3 companies):`, [...overclaimed]);
  }

  const guardedCandidates = candidates.filter(c => !overclaimed.has(c.domain));

  // Step 3: Validate against homepage <title> / og:site_name (Method c)
  const validatedPairs: Array<{
    company_key: string;
    domain: string;
    source: string;
    confidence: 'high' | 'medium' | 'low';
    metaTitle?: string;
  }> = [];

  console.log(`Running validation guard on ${guardedCandidates.length} candidates...`);

  for (let i = 0; i < guardedCandidates.length; i++) {
    const c = guardedCandidates[i];

    if (args.skipValidation) {
      validatedPairs.push(c);
      continue;
    }

    await rateLimiter.acquire();
    const meta = await fetchHomepageMeta(c.domain, { timeoutMs: 3500 }).catch(() => null);

    const matches = validateDomainMatch(c.company_key, c.domain, meta?.title, meta?.ogSiteName);

    if (matches) {
      validatedPairs.push({
        ...c,
        metaTitle: meta?.title,
      });
      if (args.verbose) {
        console.log(`[${c.company_key}] VALIDATED: ${c.domain} (title: "${meta?.title || ''}")`);
      }
    } else {
      // Allow official Workable API domain if it directly contains the company key tokens
      if (c.source === 'discovered:ats_workable' && looselyMatchesCompany(c.company_key, c.domain)) {
        validatedPairs.push(c);
        if (args.verbose) {
          console.log(`[${c.company_key}] VALIDATED (ats_workable authority fallback): ${c.domain}`);
        }
      } else if (args.verbose) {
        console.log(`[${c.company_key}] REJECTED title mismatch for ${c.domain} (title: "${meta?.title || 'none'}")`);
      }
    }

    if ((i + 1) % 20 === 0 || i + 1 === guardedCandidates.length) {
      process.stdout.write(`Validated ${validatedPairs.length} / ${i + 1} checked...\r`);
    }
  }

  console.log(`\n=== Summary ===`);
  console.log(`Total companies processed: ${companies.length}`);
  console.log(`Initial candidates found:  ${candidates.length} (${(candidates.length / companies.length * 100).toFixed(1)}%)`);
  console.log(`Overclaimed rejected:      ${candidates.length - guardedCandidates.length}`);
  console.log(`Passed validation:         ${validatedPairs.length} (${(validatedPairs.length / companies.length * 100).toFixed(1)}% net coverage)`);

  // Step 4: Write to DB if --write specified
  if (args.write) {
    console.log(`Writing ${validatedPairs.length} rows to company_domains...`);
    let written = 0;
    let gated = 0;
    for (const item of validatedPairs) {
      // company_domains is keyed like the logo endpoint (companyKey), and only a domain that looks like the company is stored
      const key = companyKey(item.company_key);
      if (!key || !domainLooksLikeCompany(key, item.domain)) {
        gated++;
        continue;
      }
      const res = await pool.query(
        `INSERT INTO company_domains (company_key, domain, source)
         VALUES ($1, $2, $3)
         ON CONFLICT (company_key) DO NOTHING`,
        [key, item.domain, item.source]
      );
      if (res.rowCount && res.rowCount > 0) written++;
    }
    console.log(`Skipped ${gated} pairs whose domain does not look like the company (domainLooksLikeCompany).`);
    console.log(`Successfully inserted ${written} new rows into company_domains.`);
  } else {
    console.log(`Dry-run mode: no changes written to database.`);
  }

  await pool.end();
}

if (process.argv[1] && process.argv[1].endsWith('discover-domains.ts')) {
  main().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
