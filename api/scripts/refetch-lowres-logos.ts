/**
 * scripts/refetch-lowres-logos.ts
 *
 * Re-fetches logos for companies with low-resolution stored logos.
 * Reads a company_key|WxH file, resolves domain candidates via company_domains
 * and heuristics (the way prefetch-logos does), runs fetchLogoForDomain,
 * and prints before/after dimensions.
 *
 * In DRY-RUN mode (default):
 *   Prints: company_key old WxH -> new WxH (source)
 *   Plus a summary: improved / unchanged / failed
 *
 * With --write flag:
 *   Upserts into company_logos only when the new image is strictly larger.
 *
 * Usage:
 *   npx tsx scripts/refetch-lowres-logos.ts [options] [file]
 *
 * Options:
 *   --limit N        Process at most N entries (e.g. 5 for testing)
 *   --write          Persist strictly larger logos into company_logos
 *   --concurrency N  Max concurrent fetches (default 2)
 *   --verbose, -v    Verbose per-candidate logging
 *   --help, -h       Show help message
 */

import fs from 'fs';
import path from 'path';
import { pool, DB } from '../src/db';
import {
  decodeHtmlEntities,
  extractDomainFromUrl,
  fetchHomepageMeta,
  fetchLogoForDomain,
  getImageDimensions,
  getLogoUrlOverride,
  isGenericCompanyName,
  isSvgImage,
  isTenantIdLike,
  looselyMatchesCompany,
  normalizeCompanyKey,
  resolveDomainCandidatesDetailed,
  type FetchLogoResult,
} from '../src/logos';

export interface RefetchOptions {
  filePath: string;
  limit: number;
  write: boolean;
  concurrency: number;
  verbose: boolean;
}

export function parseArgs(args: string[]): RefetchOptions {
  let filePath = '/tmp/claude-1000/-home-hari-career-agent-web/13af9b84-4080-48be-a137-170b18545e93/scratchpad/lowres_logos.psv';
  let limit = 0;
  let write = false;
  let concurrency = 2;
  let verbose = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--limit') {
      limit = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--limit=')) {
      limit = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--write') {
      write = true;
    } else if (arg === '--concurrency') {
      concurrency = parseInt(args[++i] || '2', 10);
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: npx tsx scripts/refetch-lowres-logos.ts [options] [file]
Options:
  --limit N        Process at most N companies (0 = all)
  --write          Persist into company_logos only when strictly larger
  --concurrency N  Max concurrent workers (default 2)
  --verbose, -v    Verbose output
  --help, -h       Show this message
`);
      process.exit(0);
    } else if (!arg.startsWith('-')) {
      filePath = arg;
    }
  }

  return { filePath, limit, write, concurrency, verbose };
}

export interface RefetchRow {
  companyKey: string;
  oldW: number;
  oldH: number;
  oldDimStr: string;
}

export function parseInputLines(content: string): RefetchRow[] {
  const rows: RefetchRow[] = [];
  const lines = content.split('\n');

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = trimmed.split('|');
    if (parts.length < 2) continue;
    const key = parts[0].trim();
    const oldDimStr = parts[1].trim();
    const dimParts = oldDimStr.toLowerCase().split('x');
    const oldW = parseInt(dimParts[0], 10) || 0;
    const oldH = parseInt(dimParts[1], 10) || 0;
    rows.push({ companyKey: key, oldW, oldH, oldDimStr });
  }

  return rows;
}

export function isStrictlyLarger(
  newLogo: FetchLogoResult,
  oldW: number,
  oldH: number
): boolean {
  const isSvg = isSvgImage(newLogo.contentType, newLogo.bytes);
  if (isSvg) {
    // Vector format is strictly larger than any low-res raster
    return true;
  }
  const newW = newLogo.width || 0;
  const newH = newLogo.height || 0;
  if (!newW || !newH) return false;

  const newArea = newW * newH;
  const oldArea = oldW * oldH;
  const newMax = Math.max(newW, newH);
  const oldMax = Math.max(oldW, oldH);

  return newArea > oldArea || (newMax > oldMax && newArea >= oldArea);
}

export async function resolveAndFetchLogo(
  companyKey: string,
  verbose = false
): Promise<FetchLogoResult | null> {
  const cleanKey = normalizeCompanyKey(companyKey);
  if (!cleanKey || isTenantIdLike(cleanKey) || isGenericCompanyName(cleanKey)) {
    return null;
  }

  // 0. Direct logo URL override
  const overrideUrl = await getLogoUrlOverride(cleanKey).catch(() => null);
  if (overrideUrl) {
    const fetched = await fetchLogoForDomain(extractDomainFromUrl(overrideUrl) || cleanKey, {
      htmlIconUrl: overrideUrl,
    });
    if (fetched) return fetched;
  }

  // 1. Query company_domains and jobs if DB is available
  let seedDomain: string | null = null;
  let jobRows: Array<{ apply_url?: string | null; url?: string | null }> = [];

  try {
    const domRow = await DB.prepare(
      'SELECT domain FROM company_domains WHERE company_key = ?'
    ).bind(cleanKey).first<{ domain: string }>().catch(() => null);
    if (domRow?.domain) {
      seedDomain = domRow.domain;
    }
  } catch {
    // DB may be offline; proceed with heuristics
  }

  try {
    const jobs = await DB.read(
      `SELECT apply_url, url FROM jobs
       WHERE company_key(company) = ? AND status = 'active' AND is_flagged = false AND hidden_reason IS NULL
       ORDER BY posted_at DESC NULLS LAST, created_at DESC
       LIMIT 5`
    ).bind(cleanKey).all<{ apply_url?: string | null; url?: string | null }>().catch(() => ({ results: [] }));
    jobRows = jobs.results || [];
  } catch {
    // DB may be offline; proceed with heuristics
  }

  const detailedCandidates = resolveDomainCandidatesDetailed(cleanKey, jobRows, seedDomain);
  if (detailedCandidates.length === 0) {
    return null;
  }

  for (const item of detailedCandidates) {
    if (item.isGuessed) {
      if (cleanKey.replace(/[^a-z0-9]/g, '').length < 4) continue;
      const meta = await fetchHomepageMeta(item.domain).catch(() => null);
      const titleMatch =
        meta &&
        (looselyMatchesCompany(cleanKey, meta.title || '') ||
          looselyMatchesCompany(cleanKey, meta.ogSiteName || ''));
      if (!titleMatch) {
        if (verbose) {
          console.log(`[${cleanKey}] Rejected guessed domain ${item.domain}: title mismatch`);
        }
        continue;
      }
      const fetched = await fetchLogoForDomain(item.domain, {
        htmlIconUrl: meta?.htmlIconUrl,
      });
      if (fetched) return fetched;
    } else {
      const fetched = await fetchLogoForDomain(item.domain);
      if (fetched) return fetched;
    }
  }

  return null;
}

export async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(options.filePath)) {
    console.error(`Input file not found: ${options.filePath}`);
    process.exit(1);
  }

  const content = fs.readFileSync(options.filePath, 'utf8');
  let rows = parseInputLines(content);
  if (options.limit > 0) {
    rows = rows.slice(0, options.limit);
  }

  console.log(`Loaded ${rows.length} low-res entries from ${options.filePath}`);
  console.log(`Mode: ${options.write ? 'WRITE (persisting strictly larger logos)' : 'DRY-RUN (default, no DB writes)'}\n`);

  let improved = 0;
  let unchanged = 0;
  let failed = 0;

  for (const row of rows) {
    const cleanKey = normalizeCompanyKey(row.companyKey);
    try {
      const newLogo = await resolveAndFetchLogo(row.companyKey, options.verbose);
      if (!newLogo) {
        failed++;
        console.log(`${cleanKey} ${row.oldDimStr} -> failed`);
        continue;
      }

      const isSvg = isSvgImage(newLogo.contentType, newLogo.bytes);
      const newDimStr = isSvg ? 'SVG' : `${newLogo.width || 0}x${newLogo.height || 0}`;
      const strictlyLarger = isStrictlyLarger(newLogo, row.oldW, row.oldH);

      if (strictlyLarger) {
        improved++;
        console.log(`${cleanKey} ${row.oldDimStr} -> ${newDimStr} (${newLogo.source}) [improved]`);

        if (options.write) {
          await pool.query(
            `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
             VALUES ($1, $2, $3, NOW(), FALSE)
             ON CONFLICT (company_key) DO UPDATE
             SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at, not_found = FALSE`,
            [cleanKey, newLogo.contentType, newLogo.bytes]
          ).catch((err) => {
            console.error(`  [db error] Failed to update ${cleanKey}:`, err.message);
          });
        }
      } else {
        unchanged++;
        console.log(`${cleanKey} ${row.oldDimStr} -> ${newDimStr} (${newLogo.source}) [unchanged]`);
      }
    } catch (err: any) {
      failed++;
      console.log(`${cleanKey} ${row.oldDimStr} -> failed (${err.message})`);
    }
  }

  console.log(`\nSummary:`);
  console.log(`  improved:  ${improved}`);
  console.log(`  unchanged: ${unchanged}`);
  console.log(`  failed:    ${failed}`);
  console.log(`  total:     ${rows.length}`);

  await pool.end().catch(() => {});
}

if (process.env.NODE_ENV !== 'test' && require.main === module) {
  main().catch(async (err) => {
    console.error('Fatal error in refetch-lowres-logos:', err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
}
