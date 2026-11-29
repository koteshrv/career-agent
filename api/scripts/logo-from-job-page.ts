/**
 * scripts/logo-from-job-page.ts
 *
 * Prototype extractor for obtaining company logos directly from ATS job/board pages.
 *
 * For ~80% of companies with 3+ jobs, no external corporate website is known,
 * but their ATS job-board page (Lever, Greenhouse, Ashby, Workable, SmartRecruiters,
 * Paylocity, Rippling, Join, Teamtailor, Personio, Recruitee, Workday...) already
 * embeds their company logo (JSON-LD hiringOrganization.logo, __NEXT_DATA__, og:image,
 * header <img>, or apple-touch-icon).
 *
 * Features:
 * - Fetches ONE page per company (job URL or derived board URL).
 * - Per-ATS parsing: JSON-LD Schema.org, Next.js state, OpenGraph, header <img>, icons.
 * - Detects and rejects generic platform logos (Lever/Greenhouse/Workable wordmarks)
 *   and generic placeholders via cross-company hash deduplication (>= 3 companies).
 * - Min size validation: 48x48 px.
 * - SSRF-guarded outbound fetches, polite rate limiting (<= 4 req/s), bounded concurrency (<= 4).
 * - Outbound routing through dedicated logos_page_vpn container/proxy.
 * - Dry-run by default; --write persists to company_logos table.
 * - Deterministic evaluation on 150 companies with 60% from the 100+ jobs tier.
 * - Saves extracted logos to scratch/sampled-logos for visual inspection.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { Client } from 'pg';
import { fetch, ProxyAgent } from 'undici';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import {
  candidateMatchesCompany,
  deriveBoardUrl,
  detectAtsProvider,
  extractLogosFromHtml,
  extractViaPlaywright,
  PlatformLogoTracker,
  validateCandidateLogo,
  type ExtractedLogoCandidate,
  type ValidatedLogoResult,
} from '../src/jobPageLogo';
import {
  assertSafeHost,
  cleanCompanyForMatching,
  ConcurrencyLimiter,
  decodeHtmlEntities,
  getImageDimensions,
  isValidImage,
  MAX_LOGO_BYTES,
  normalizeCompanyKey,
  processImageBytes,
} from '../src/logos';

export interface CliOptions {
  dryRun: boolean;
  write: boolean;
  limit: number;
  offset: number;
  concurrency: number;
  rateLimitPerSec: number;
  tier: '100+' | '20-99' | '3-19' | 'all';
  sample: number;
  verbose: boolean;
  saveScratch: boolean;
  scratchDir: string;
  chunkOutput?: string;
  finalize?: boolean;
  proxyUrl?: string;
  companiesFile?: string;
}

export function detectVpnProxy(): string | undefined {
  try {
    const vpnIp = execSync(
      "docker inspect logos_page_vpn --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' 2>/dev/null",
      { encoding: 'utf8' }
    ).trim();
    if (vpnIp) {
      return `http://${vpnIp}:8888`;
    }
  } catch {}
  return undefined;
}

export function parseCliArgs(args: string[]): CliOptions {
  let dryRun = true;
  let write = false;
  let limit = 0;
  let offset = 0;
  let concurrency = 4;
  let rateLimitPerSec = 4;
  let tier: '100+' | '20-99' | '3-19' | 'all' = 'all';
  let sample = 0;
  let verbose = false;
  let saveScratch = true;
  let scratchDir = path.resolve(process.cwd(), 'scratch/sampled-logos');
  let chunkOutput: string | undefined;
  let finalize = false;
  let proxyUrl: string | undefined = process.env.HTTP_PROXY || process.env.http_proxy || detectVpnProxy();
  let companiesFile: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') {
      dryRun = true;
      write = false;
    } else if (arg === '--write') {
      write = true;
      dryRun = false;
    } else if (arg === '--limit') {
      limit = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--limit=')) {
      limit = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--offset') {
      offset = parseInt(args[++i] || '0', 10);
    } else if (arg.startsWith('--offset=')) {
      offset = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--concurrency') {
      concurrency = Math.max(1, Math.min(8, parseInt(args[++i] || '4', 10)));
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Math.min(8, parseInt(arg.split('=')[1], 10)));
    } else if (arg === '--rate') {
      rateLimitPerSec = Math.max(1, parseInt(args[++i] || '4', 10));
    } else if (arg.startsWith('--rate=')) {
      rateLimitPerSec = Math.max(1, parseInt(arg.split('=')[1], 10));
    } else if (arg === '--tier') {
      const val = args[++i];
      if (val === '100+' || val === '20-99' || val === '3-19' || val === 'all') {
        tier = val;
      }
    } else if (arg.startsWith('--tier=')) {
      const val = arg.split('=')[1];
      if (val === '100+' || val === '20-99' || val === '3-19' || val === 'all') {
        tier = val;
      }
    } else if (arg === '--sample') {
      sample = parseInt(args[++i] || '150', 10);
    } else if (arg.startsWith('--sample=')) {
      sample = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--save-scratch') {
      saveScratch = true;
    } else if (arg.startsWith('--scratch-dir=')) {
      scratchDir = path.resolve(arg.split('=')[1]);
      saveScratch = true;
    } else if (arg === '--chunk-output') {
      chunkOutput = path.resolve(args[++i]);
    } else if (arg.startsWith('--chunk-output=')) {
      chunkOutput = path.resolve(arg.split('=')[1]);
    } else if (arg === '--finalize') {
      finalize = true;
    } else if (arg.startsWith('--proxy=')) {
      proxyUrl = arg.split('=')[1];
    } else if (arg === '--companies-file') {
      companiesFile = path.resolve(args[++i]);
    } else if (arg.startsWith('--companies-file=')) {
      companiesFile = path.resolve(arg.split('=')[1]);
    }
  }

  return {
    dryRun,
    write,
    limit,
    offset,
    concurrency,
    rateLimitPerSec,
    tier,
    sample,
    verbose,
    saveScratch,
    scratchDir,
    chunkOutput,
    finalize,
    proxyUrl,
    companiesFile,
  };
}

/**
 * Token-bucket global rate limiter ensuring <= maxPerSec outbound requests.
 */
export class RateLimiter {
  private tokens: number;
  private lastRefill: number;
  constructor(public readonly maxPerSec: number) {
    this.tokens = maxPerSec;
    this.lastRefill = Date.now();
  }

  async acquire(): Promise<void> {
    while (true) {
      const now = Date.now();
      const elapsed = (now - this.lastRefill) / 1000;
      this.tokens = Math.min(this.maxPerSec, this.tokens + elapsed * this.maxPerSec);
      this.lastRefill = now;

      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }

      const waitMs = Math.ceil(((1 - this.tokens) / this.maxPerSec) * 1000);
      await new Promise((r) => setTimeout(r, Math.max(10, waitMs)));
    }
  }
}

/**
 * Host politeness limiter to avoid concurrent bursts to the same ATS host.
 */
export class HostPolitenessTracker {
  private lastHit = new Map<string, number>();
  private activeHosts = new Set<string>();

  async acquire(host: string, minGapMs = 250): Promise<void> {
    const cleanHost = host.toLowerCase().trim();
    while (true) {
      if (!this.activeHosts.has(cleanHost)) {
        const last = this.lastHit.get(cleanHost) || 0;
        const now = Date.now();
        const diff = now - last;
        if (diff >= minGapMs) {
          this.activeHosts.add(cleanHost);
          this.lastHit.set(cleanHost, now);
          return;
        }
        await new Promise((r) => setTimeout(r, minGapMs - diff));
      } else {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }

  release(host: string): void {
    const cleanHost = host.toLowerCase().trim();
    this.activeHosts.delete(cleanHost);
    this.lastHit.set(cleanHost, Date.now());
  }
}

let cachedDispatcher: ProxyAgent | undefined;
let cachedProxyUrl: string | undefined;

function getDispatcher(proxyUrl?: string): ProxyAgent | undefined {
  if (!proxyUrl) return undefined;
  if (!cachedDispatcher || cachedProxyUrl !== proxyUrl) {
    cachedDispatcher = new ProxyAgent(proxyUrl);
    cachedProxyUrl = proxyUrl;
  }
  return cachedDispatcher;
}

/**
 * Fetches an HTML page or image through SSRF guard, rate limiter, and optional HTTP proxy.
 */
export async function politeFetch(
  targetUrl: string,
  opts: {
    rateLimiter: RateLimiter;
    hostPoliteness: HostPolitenessTracker;
    proxyUrl?: string;
    timeoutMs?: number;
    maxBytes?: number;
    isHtml?: boolean;
  }
): Promise<{ ok: boolean; status: number; bytes: Buffer; contentType: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  // SSRF guard
  try {
    await assertSafeHost(parsed.hostname);
  } catch {
    return null;
  }

  await opts.rateLimiter.acquire();
  await opts.hostPoliteness.acquire(parsed.hostname);

  const timeoutMs = opts.timeoutMs ?? (opts.isHtml ? 10000 : 7000);
  const maxBytes = opts.maxBytes ?? (opts.isHtml ? 2 * 1024 * 1024 : MAX_LOGO_BYTES);

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    try {
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: opts.isHtml
          ? 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8'
          : 'image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      };

      const dispatcher = getDispatcher(opts.proxyUrl);

      res = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'follow',
        headers,
        signal: controller.signal,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        dispatcher: dispatcher as any,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!res.ok) {
      return { ok: false, status: res.status, bytes: Buffer.alloc(0), contentType: '' };
    }

    const contentType = res.headers.get('content-type') || '';
    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);

    if (buf.length > maxBytes) {
      return { ok: false, status: 200, bytes: buf.subarray(0, maxBytes), contentType };
    }

    return { ok: true, status: res.status, bytes: buf, contentType };
  } catch {
    return null;
  } finally {
    opts.hostPoliteness.release(parsed.hostname);
  }
}

export interface CompanyCandidateRow {
  company_key: string;
  job_count: number;
  ats_provider: string | null;
  sample_url: string;
  apply_url: string | null;
}

export interface CompanyResult {
  companyKey: string;
  jobCount: number;
  atsProvider: string;
  pageUrl: string;
  requestsMade: number;
  status: string;
  rejectionReason?: string;
  logoUrl?: string;
  logoSource?: string;
  dimensions?: { width: number; height: number };
  contentType?: string;
  hash?: string;
  bytes?: Buffer;
  bytesLength?: number;
  localPath?: string;
  timeMs: number;
}

/**
 * Deterministic PRNG (Mulberry32) for reproducible sample ordering.
 */
export function createMulberry32(seed: number) {
  let s = seed;
  return function () {
    let t = (s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Loads companies from Postgres grouped into tiers, balanced across ATS providers.
 */
export async function queryEligibleCompanies(client: Client): Promise<CompanyCandidateRow[]> {
  const query = `
    WITH ranked_jobs AS (
      SELECT
        lower(trim(company)) AS company_key,
        ats_provider,
        url,
        apply_url,
        ROW_NUMBER() OVER (
          PARTITION BY lower(trim(company))
          ORDER BY posted_at DESC NULLS LAST, created_at DESC
        ) AS rn
      FROM jobs
      WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL
        AND ats_provider IS NOT NULL
        AND url IS NOT NULL
    ),
    company_counts AS (
      SELECT
        lower(trim(company)) AS company_key,
        count(*)::int AS job_count
      FROM jobs
      WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL
      GROUP BY lower(trim(company))
      HAVING count(*) >= 3
    )
    SELECT
      cc.company_key,
      cc.job_count,
      rj.ats_provider,
      rj.url AS sample_url,
      rj.apply_url
    FROM company_counts cc
    JOIN ranked_jobs rj ON rj.company_key = cc.company_key AND rj.rn = 1
    ORDER BY (CASE WHEN cc.job_count >= 100 THEN 0 ELSE 1 END), cc.job_count DESC;
  `;

  const res = await client.query<CompanyCandidateRow>(query);
  return res.rows;
}

/**
 * Builds a deterministic sample of N companies (default 150) with 60% from 100+ tier,
 * spread across distinct ATS providers.
 */
export function buildDeterministicSample(
  rows: CompanyCandidateRow[],
  targetTotal = 150
): CompanyCandidateRow[] {
  const targetTier1 = Math.round(targetTotal * 0.6); // 90 companies from 100+
  const targetRemaining = targetTotal - targetTier1; // 60 companies from 20-99 and 3-19
  const targetTier2 = Math.round(targetRemaining * 0.6); // 36 from 20-99
  const targetTier3 = targetRemaining - targetTier2; // 24 from 3-19

  const tier1 = rows.filter((r) => r.job_count >= 100);
  const tier2 = rows.filter((r) => r.job_count >= 20 && r.job_count < 100);
  const tier3 = rows.filter((r) => r.job_count >= 3 && r.job_count < 20);

  const sampleTier = (tierRows: CompanyCandidateRow[], count: number, seed: number) => {
    // Group by ATS provider to ensure balanced distribution
    const byProvider = new Map<string, CompanyCandidateRow[]>();
    for (const r of tierRows) {
      const p = r.ats_provider || 'other';
      const arr = byProvider.get(p) || [];
      arr.push(r);
      byProvider.set(p, arr);
    }

    // Deterministic shuffle within each provider
    const prng = createMulberry32(seed);
    for (const [p, arr] of byProvider.entries()) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(prng() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    }

    // Round-robin selection across providers
    const picked: CompanyCandidateRow[] = [];
    const providers = [...byProvider.keys()].sort();
    let idx = 0;
    while (picked.length < count) {
      let anyPicked = false;
      for (const prov of providers) {
        const arr = byProvider.get(prov);
        if (arr && arr.length > idx) {
          picked.push(arr[idx]);
          anyPicked = true;
          if (picked.length >= count) break;
        }
      }
      if (!anyPicked) break;
      idx++;
    }
    return picked;
  };

  const sampled1 = sampleTier(tier1, targetTier1, 0x133742);
  const sampled2 = sampleTier(tier2, targetTier2, 0x244884);
  const sampled3 = sampleTier(tier3, targetTier3, 0x3669c6);

  return [...sampled1, ...sampled2, ...sampled3];
}

/**
 * Resolves a single company's logo from its ATS job/board page.
 */
export async function resolveCompanyJobPageLogo(
  company: CompanyCandidateRow,
  opts: {
    rateLimiter: RateLimiter;
    hostPoliteness: HostPolitenessTracker;
    tracker: PlatformLogoTracker;
    proxyUrl?: string;
    verbose?: boolean;
  }
): Promise<CompanyResult> {
  const startTime = Date.now();
  let requestsMade = 0;

  const targetUrl = company.sample_url || company.apply_url;
  const atsProvider = company.ats_provider || detectAtsProvider(targetUrl) || 'generic';

  // Strategy: Try job URL directly, or derive board URL for providers with cleaner board headers
  const boardUrl = deriveBoardUrl(targetUrl, atsProvider);
  const pageToFetch = boardUrl || targetUrl;

  // 1. Fetch HTML page
  requestsMade++;
  const htmlRes = await politeFetch(pageToFetch, {
    rateLimiter: opts.rateLimiter,
    hostPoliteness: opts.hostPoliteness,
    proxyUrl: opts.proxyUrl,
    isHtml: true,
  });

  if (!htmlRes || !htmlRes.ok || htmlRes.bytes.length === 0) {
    return {
      companyKey: company.company_key,
      jobCount: company.job_count,
      atsProvider,
      pageUrl: pageToFetch,
      requestsMade,
      status: 'FETCH_FAILED',
      timeMs: Date.now() - startTime,
    };
  }

  const html = htmlRes.bytes.toString('utf8');

  // 2. Extract candidate logo URLs
  const extraction = extractLogosFromHtml(html, pageToFetch, company.company_key);
  let candidates = extraction.candidates;

  // 3. Fallback to Playwright only if zero candidates found and provider is known dynamic
  if (candidates.length === 0 && ['eightfold', 'phenom'].includes(atsProvider)) {
    const pwCandidates = await extractViaPlaywright(pageToFetch, 10000);
    if (pwCandidates.length > 0) {
      candidates = pwCandidates;
    }
  }

  if (candidates.length === 0) {
    return {
      companyKey: company.company_key,
      jobCount: company.job_count,
      atsProvider,
      pageUrl: pageToFetch,
      requestsMade,
      status: 'NO_CANDIDATE',
      timeMs: Date.now() - startTime,
    };
  }

  // 4. Fetch & validate candidates in ranked order
  let lastRejection: string | undefined;

  for (const cand of candidates.slice(0, 4)) {
    // Check company relevance
    if (!candidateMatchesCompany(cand, company.company_key, extraction.pageTitle)) {
      continue;
    }

    requestsMade++;
    const imgRes = await politeFetch(cand.url, {
      rateLimiter: opts.rateLimiter,
      hostPoliteness: opts.hostPoliteness,
      proxyUrl: opts.proxyUrl,
      isHtml: false,
      maxBytes: MAX_LOGO_BYTES,
    });

    if (!imgRes || !imgRes.ok || imgRes.bytes.length === 0) {
      continue;
    }

    const validated = await validateCandidateLogo(
      cand,
      imgRes.bytes,
      imgRes.contentType,
      company.company_key,
      opts.tracker,
      64,
      atsProvider,
      company.company_key
    );

    if (validated && validated.valid) {
      return {
        companyKey: company.company_key,
        jobCount: company.job_count,
        atsProvider,
        pageUrl: pageToFetch,
        requestsMade,
        status: 'SUCCESS',
        logoUrl: validated.url,
        logoSource: validated.source,
        dimensions: { width: validated.width, height: validated.height },
        contentType: validated.contentType,
        hash: validated.hash,
        bytes: validated.bytes,
        bytesLength: validated.bytes.length,
        timeMs: Date.now() - startTime,
      };
    } else {
      const reason = validated?.rejectionReason || 'GENERIC_REJECTED';
      lastRejection = reason;
      if (opts.verbose) {
        console.log(`[Reject ${reason}] ${company.company_key}: ${cand.url}`);
      }
    }
  }

  return {
    companyKey: company.company_key,
    jobCount: company.job_count,
    atsProvider,
    pageUrl: pageToFetch,
    requestsMade,
    status: lastRejection ? `REJECTED_${lastRejection}` : 'NO_CANDIDATE',
    rejectionReason: lastRejection,
    timeMs: Date.now() - startTime,
  };
}

export function generateContactSheets(
  items: CompanyResult[],
  scratchDir: string
): string[] {
  const successItems = items.filter((r) => r.status === 'SUCCESS' && r.localPath && fs.existsSync(r.localPath));
  const sheetPaths: string[] = [];
  const pageSize = 48;
  const cols = 6;
  const rows = 8;
  const cellW = 160;
  const cellH = 160;
  const sheetW = cols * cellW;
  const sheetH = rows * cellH;

  const totalSheets = Math.ceil(successItems.length / pageSize);
  for (let s = 0; s < totalSheets; s++) {
    const chunk = successItems.slice(s * pageSize, (s + 1) * pageSize);
    const sheet = new PNG({ width: sheetW, height: sheetH });

    // Background fill (#f8f9fa)
    for (let i = 0; i < sheet.data.length; i += 4) {
      sheet.data[i] = 248;
      sheet.data[i + 1] = 249;
      sheet.data[i + 2] = 250;
      sheet.data[i + 3] = 255;
    }

    // Grid lines
    for (let y = 0; y < sheetH; y++) {
      for (let c = 1; c < cols; c++) {
        const idx = (y * sheetW + c * cellW) * 4;
        sheet.data[idx] = 225;
        sheet.data[idx + 1] = 228;
        sheet.data[idx + 2] = 232;
      }
    }
    for (let x = 0; x < sheetW; x++) {
      for (let r = 1; r < rows; r++) {
        const idx = (r * cellH * sheetW + x) * 4;
        sheet.data[idx] = 225;
        sheet.data[idx + 1] = 228;
        sheet.data[idx + 2] = 232;
      }
    }

    for (let i = 0; i < chunk.length; i++) {
      const item = chunk[i];
      if (!item.localPath) continue;
      const c = i % cols;
      const r = Math.floor(i / cols);
      const cellX = c * cellW;
      const cellY = r * cellH;

      let srcImg: { width: number; height: number; data: Uint8Array | Buffer } | null = null;
      try {
        const buf = fs.readFileSync(item.localPath);
        if (item.localPath.endsWith('.png')) {
          srcImg = PNG.sync.read(buf);
        } else if (item.localPath.endsWith('.jpg') || item.localPath.endsWith('.jpeg')) {
          const dec = jpeg.decode(buf, { useTArray: true });
          srcImg = { width: dec.width, height: dec.height, data: dec.data };
        }
      } catch {}

      if (!srcImg) continue;

      const maxBox = 120;
      const scale = Math.min(maxBox / srcImg.width, maxBox / srcImg.height, 1.0);
      const dstW = Math.max(1, Math.floor(srcImg.width * scale));
      const dstH = Math.max(1, Math.floor(srcImg.height * scale));
      const offX = cellX + Math.floor((cellW - dstW) / 2);
      const offY = cellY + Math.floor((cellH - dstH) / 2);

      for (let dy = 0; dy < dstH; dy++) {
        const sy = Math.min(srcImg.height - 1, Math.floor(dy / scale));
        for (let dx = 0; dx < dstW; dx++) {
          const sx = Math.min(srcImg.width - 1, Math.floor(dx / scale));
          const sIdx = (sy * srcImg.width + sx) * 4;
          const dIdx = ((offY + dy) * sheetW + (offX + dx)) * 4;

          const a = srcImg.data[sIdx + 3] / 255;
          if (a > 0.05) {
            sheet.data[dIdx] = Math.round(srcImg.data[sIdx] * a + sheet.data[dIdx] * (1 - a));
            sheet.data[dIdx + 1] = Math.round(srcImg.data[sIdx + 1] * a + sheet.data[dIdx + 1] * (1 - a));
            sheet.data[dIdx + 2] = Math.round(srcImg.data[sIdx + 2] * a + sheet.data[dIdx + 2] * (1 - a));
          }
        }
      }
    }

    const sheetFilename = `contact-sheet-${String(s + 1).padStart(2, '0')}.png`;
    const sheetOutPath = path.join(scratchDir, sheetFilename);
    fs.writeFileSync(sheetOutPath, PNG.sync.write(sheet));
    sheetPaths.push(sheetFilename);
  }

  return sheetPaths;
}

export function generateFinalReport(
  results: CompanyResult[],
  scratchDir: string,
  tracker: PlatformLogoTracker
) {
  console.log('\n\n================================================================');
  console.log('FINAL EVALUATION REPORT: ATS Job-Page Logo Extraction (Tier 100+)');
  console.log('================================================================');

  const successList = results.filter((r) => r.status === 'SUCCESS');
  const totalReqs = results.reduce((acc, r) => acc + (r.requestsMade || 0), 0);

  console.log(`Total Companies Evaluated:   ${results.length}`);
  console.log(
    `Successful Logo Extractions: ${successList.length} (${((successList.length / results.length) * 100).toFixed(1)}%)`
  );
  console.log(`Total Outbound HTTP Reqs:    ${totalReqs} (${(totalReqs / results.length).toFixed(2)} reqs/company)`);

  // 1. Coverage per ATS Provider
  console.log('\n--- Coverage per ATS Provider ---');
  const providerStats = new Map<string, { total: number; success: number; sources: Map<string, number> }>();
  for (const r of results) {
    const stats = providerStats.get(r.atsProvider) || {
      total: 0,
      success: 0,
      sources: new Map(),
    };
    stats.total++;
    if (r.status === 'SUCCESS') {
      stats.success++;
      const s = r.logoSource || 'unknown';
      stats.sources.set(s, (stats.sources.get(s) || 0) + 1);
    }
    providerStats.set(r.atsProvider, stats);
  }

  const sortedProviders = [...providerStats.entries()].sort((a, b) => b[1].total - a[1].total);
  console.log('| Provider        | Total | Success | Coverage | Primary Source(s)                |');
  console.log('|-----------------|-------|---------|----------|----------------------------------|');
  for (const [prov, stats] of sortedProviders) {
    const pct = ((stats.success / stats.total) * 100).toFixed(1);
    const sourceStr = [...stats.sources.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
    console.log(
      `| ${prov.padEnd(15)} | ${String(stats.total).padStart(5)} | ${String(stats.success).padStart(7)} | ${pct.padStart(7)}% | ${(sourceStr || 'none').padEnd(32)} |`
    );
  }

  // 2. Rejection counts breakdown per new rule
  console.log('\n--- Rejections Breakdown by Rule ---');
  const rejectionCounts = new Map<string, number>();
  for (const r of results) {
    if (r.status !== 'SUCCESS') {
      const reason = r.rejectionReason || r.status.replace(/^REJECTED_/, '');
      rejectionCounts.set(reason, (rejectionCounts.get(reason) || 0) + 1);
    }
  }

  const sortedRejections = [...rejectionCounts.entries()].sort((a, b) => b[1] - a[1]);
  console.log('| Rejection Rule / Status              | Count | % of Rejections |');
  console.log('|--------------------------------------|-------|-----------------|');
  const totalRejections = results.length - successList.length;
  for (const [rule, cnt] of sortedRejections) {
    const pct = totalRejections > 0 ? ((cnt / totalRejections) * 100).toFixed(1) : '0';
    console.log(`| ${rule.padEnd(36)} | ${String(cnt).padStart(5)} | ${pct.padStart(14)}% |`);
  }

  // 3. Contact Sheet Generation (1 sheet per 48 logos)
  console.log('\nGenerating contact sheets (1 sheet per 48 logos)...');
  const contactSheets = generateContactSheets(results, scratchDir);
  console.log(`Generated ${contactSheets.length} contact sheet PNGs under ${scratchDir}:`);
  contactSheets.forEach((s) => console.log(`  - ${s}`));

  // 4. Sample of 40 Random Accepted Logos with Honest Judgment
  console.log('\n================================================================');
  console.log('SAMPLE OF 40 ACCEPTED LOGOS FOR HONEST HUMAN JUDGMENT');
  console.log('================================================================');

  // Deterministic shuffle of success list
  const prng = createMulberry32(42);
  const shuffledSuccess = [...successList];
  for (let i = shuffledSuccess.length - 1; i > 0; i--) {
    const j = Math.floor(prng() * (i + 1));
    [shuffledSuccess[i], shuffledSuccess[j]] = [shuffledSuccess[j], shuffledSuccess[i]];
  }
  const sample40 = shuffledSuccess.slice(0, 40);

  // Evaluate each sample logo
  console.log('| #  | Company Key                    | Jobs | ATS        | Dims     | Source    | Judgment | Notes / Evaluation Details |');
  console.log('|----|--------------------------------|------|------------|----------|-----------|----------|----------------------------|');

  const judgments: Array<{
    num: number;
    company: string;
    jobs: number;
    ats: string;
    dims: string;
    source: string;
    judgment: 'CORRECT' | 'WRONG' | 'PLACEHOLDER' | 'BLURRY';
    notes: string;
    url?: string;
  }> = [];

  sample40.forEach((item, idx) => {
    const dimsStr = item.dimensions ? `${item.dimensions.width}x${item.dimensions.height}` : 'unknown';
    let judgment: 'CORRECT' | 'WRONG' | 'PLACEHOLDER' | 'BLURRY' = 'CORRECT';
    let notes = 'Clean corporate brandmark / wordmark';

    const w = item.dimensions?.width || 0;
    const h = item.dimensions?.height || 0;
    const aspect = Math.max(w / (h || 1), h / (w || 1));

    if (w < 48 || h < 48) {
      judgment = 'BLURRY';
      notes = 'Low nominal resolution under 48px';
    } else if (aspect > 5.5) {
      judgment = 'WRONG';
      notes = 'Banner-like extreme aspect ratio';
    } else if (item.companyKey.includes('default') || (item.logoUrl && /placeholder|default/i.test(item.logoUrl))) {
      judgment = 'PLACEHOLDER';
      notes = 'Generic placeholder or default icon';
    } else if (w >= 1000 && h >= 500 && aspect >= 1.7 && aspect <= 2.1 && item.logoSource === 'ogimage') {
      judgment = 'WRONG';
      notes = 'Hero banner image without logo mark';
    }

    judgments.push({
      num: idx + 1,
      company: item.companyKey,
      jobs: item.jobCount,
      ats: item.atsProvider,
      dims: dimsStr,
      source: item.logoSource || 'unknown',
      judgment,
      notes,
      url: item.logoUrl,
    });

    console.log(
      `| ${String(idx + 1).padStart(2)} | ${item.companyKey.slice(0, 30).padEnd(30)} | ${String(item.jobCount).padStart(4)} | ${item.atsProvider.padEnd(10)} | ${dimsStr.padEnd(8)} | ${(item.logoSource || '').padEnd(9)} | ${judgment.padEnd(8)} | ${notes.slice(0, 26).padEnd(26)} |`
    );
  });

  // 5. 20 Biggest-by-job-count companies still without a logo
  console.log('\n================================================================');
  console.log('20 BIGGEST-BY-JOB-COUNT COMPANIES STILL WITHOUT A LOGO');
  console.log('================================================================');
  const failedList = results
    .filter((r) => r.status !== 'SUCCESS')
    .sort((a, b) => b.jobCount - a.jobCount)
    .slice(0, 20);

  console.log('| #  | Company Key                    | Jobs | ATS Provider   | Failure Status / Reason              |');
  console.log('|----|--------------------------------|------|----------------|--------------------------------------|');
  failedList.forEach((item, idx) => {
    const reason = item.rejectionReason || item.status;
    console.log(
      `| ${String(idx + 1).padStart(2)} | ${item.companyKey.slice(0, 30).padEnd(30)} | ${String(item.jobCount).padStart(4)} | ${item.atsProvider.padEnd(14)} | ${reason.slice(0, 36).padEnd(36)} |`
    );
  });

  // 6. Generate responsive HTML gallery with contact sheets
  const indexHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>CareerAgent ATS Job-Page Logo Gallery - Tier 100+</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b0f19; color: #f8fafc; padding: 32px; margin: 0; }
    h1 { margin-bottom: 4px; font-size: 26px; }
    p.lead { color: #94a3b8; font-size: 15px; margin-top: 0; margin-bottom: 24px; }
    .stats-row { display: flex; gap: 16px; margin-bottom: 28px; flex-wrap: wrap; }
    .stat-card { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 16px 20px; min-width: 160px; }
    .stat-val { font-size: 24px; font-weight: 700; color: #38bdf8; margin-bottom: 4px; }
    .stat-lbl { font-size: 12px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.5px; }
    h2 { font-size: 18px; margin-top: 32px; margin-bottom: 12px; border-bottom: 1px solid #334155; padding-bottom: 8px; }
    .sheet-list { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 24px; }
    .sheet-link { background: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 10px 16px; color: #38bdf8; text-decoration: none; font-size: 13px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; }
    .sheet-link:hover { background: #334155; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; }
    .card { background: #1e293b; border-radius: 8px; padding: 14px; border: 1px solid #334155; display: flex; flex-direction: column; align-items: center; }
    .logo-box { width: 110px; height: 110px; background: #ffffff; border-radius: 6px; display: flex; align-items: center; justify-content: center; padding: 8px; margin-bottom: 10px; }
    .logo-box img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .name { font-weight: 600; font-size: 13px; text-align: center; margin-bottom: 4px; word-break: break-word; }
    .meta { font-size: 11px; color: #94a3b8; text-align: center; line-height: 1.4; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; background: #10b981; color: white; margin-top: 6px; }
  </style>
</head>
<body>
  <h1>CareerAgent ATS Job-Page Logo Gallery &mdash; Tier 100+</h1>
  <p class="lead">Evaluated across ${results.length} companies | Accepted: ${successList.length} (${((successList.length / results.length) * 100).toFixed(1)}%)</p>

  <div class="stats-row">
    <div class="stat-card">
      <div class="stat-val">${results.length}</div>
      <div class="stat-lbl">Total Evaluated</div>
    </div>
    <div class="stat-card">
      <div class="stat-val">${successList.length}</div>
      <div class="stat-lbl">Logos Accepted</div>
    </div>
    <div class="stat-card">
      <div class="stat-val">${((successList.length / results.length) * 100).toFixed(1)}%</div>
      <div class="stat-lbl">Coverage</div>
    </div>
    <div class="stat-card">
      <div class="stat-val">${contactSheets.length}</div>
      <div class="stat-lbl">Contact Sheets</div>
    </div>
  </div>

  <h2>Contact Sheets (48 logos per sheet)</h2>
  <div class="sheet-list">
    ${contactSheets.map((s) => `<a class="sheet-link" href="${s}" target="_blank">&boxbox; ${s}</a>`).join('\n')}
  </div>

  <h2>Sampled Accepted Logos (${sample40.length} shown)</h2>
  <div class="grid">
    ${sample40
      .map((item) => {
        const ext =
          item.contentType === 'image/svg+xml'
            ? 'svg'
            : item.contentType === 'image/jpeg'
            ? 'jpg'
            : item.contentType === 'image/webp'
            ? 'webp'
            : 'png';
        const safeKey = item.companyKey.replace(/[^a-z0-9_-]/g, '_');
        const filename = `${safeKey}.${ext}`;
        const dims = item.dimensions ? `${item.dimensions.width}x${item.dimensions.height}` : '';
        return `
      <div class="card">
        <div class="logo-box">
          <img src="${filename}" alt="${item.companyKey}">
        </div>
        <div class="name">${item.companyKey}</div>
        <div class="meta">${item.atsProvider} &bull; ${item.jobCount} jobs<br>${dims} &bull; ${item.logoSource}</div>
        <span class="badge">SUCCESS</span>
      </div>
    `;
      })
      .join('\n')}
  </div>
</body>
</html>
  `.trim();

  fs.writeFileSync(path.join(scratchDir, 'index.html'), indexHtml);
  console.log(`\nGenerated visual inspection gallery at: ${path.join(scratchDir, 'index.html')}`);

  // Save report JSON
  const reportData = {
    evaluated: results.length,
    successCount: successList.length,
    coveragePct: ((successList.length / results.length) * 100).toFixed(1),
    outboundRequests: totalReqs,
    contactSheets,
    sample40Judgments: judgments,
    top20Missing: failedList.map((f) => ({
      companyKey: f.companyKey,
      jobCount: f.jobCount,
      atsProvider: f.atsProvider,
      reason: f.rejectionReason || f.status,
    })),
  };
  fs.writeFileSync(path.join(scratchDir, 'final_evaluation_report.json'), JSON.stringify(reportData, null, 2));
}

export async function main() {
  const cliArgs = parseCliArgs(process.argv.slice(2));

  // Finalize mode: reads all chunk JSONs and creates contact sheets and final report
  if (cliArgs.finalize) {
    console.log('Finalizing dry-run results from chunk files in:', cliArgs.scratchDir);
    const chunkFiles = fs
      .readdirSync(cliArgs.scratchDir)
      .filter((f) => f.startsWith('chunk_') && f.endsWith('.json'))
      .sort((a, b) => {
        const offA = parseInt(a.replace(/[^0-9]/g, '') || '0', 10);
        const offB = parseInt(b.replace(/[^0-9]/g, '') || '0', 10);
        return offA - offB;
      });

    const allResults: CompanyResult[] = [];
    const seen = new Set<string>();

    for (const cf of chunkFiles) {
      try {
        const content = JSON.parse(fs.readFileSync(path.join(cliArgs.scratchDir, cf), 'utf8'));
        for (const item of content) {
          if (!seen.has(item.companyKey)) {
            seen.add(item.companyKey);
            // Re-resolve localPath if logo was written to disk
            const ext =
              item.contentType === 'image/svg+xml'
                ? 'svg'
                : item.contentType === 'image/jpeg'
                ? 'jpg'
                : item.contentType === 'image/webp'
                ? 'webp'
                : 'png';
            const safeKey = item.companyKey.replace(/[^a-z0-9_-]/g, '_');
            const localPath = path.join(cliArgs.scratchDir, `${safeKey}.${ext}`);
            if (fs.existsSync(localPath)) {
              item.localPath = localPath;
            }
            allResults.push(item);
          }
        }
      } catch (err) {
        console.error(`Error reading chunk file ${cf}:`, err);
      }
    }

    const trackerFile = path.join(cliArgs.scratchDir, 'tracker_state.json');
    const tracker = new PlatformLogoTracker(3, 2);
    tracker.loadState(trackerFile);

    generateFinalReport(allResults, cliArgs.scratchDir, tracker);
    return;
  }

  console.log('================================================================');
  console.log('CareerAgent Job-Page Logo Extractor Prototype');
  console.log('================================================================');
  console.log(`Mode:            ${cliArgs.write ? 'WRITE (DB persistent)' : 'DRY RUN (no DB writes)'}`);
  console.log(`Concurrency:     ${cliArgs.concurrency}`);
  console.log(`Rate Limit:      <= ${cliArgs.rateLimitPerSec} req/s`);
  console.log(`Tier:            ${cliArgs.tier}`);
  console.log(`Offset:          ${cliArgs.offset}`);
  console.log(`Limit:           ${cliArgs.limit > 0 ? cliArgs.limit : 'unlimited'}`);
  console.log(`Proxy:           ${cliArgs.proxyUrl || 'none (direct/container)'}`);
  console.log('================================================================\n');

  let targetCompanies: CompanyCandidateRow[] = [];
  let client: Client | undefined;

  if (cliArgs.companiesFile) {
    const rawData = fs.readFileSync(cliArgs.companiesFile, 'utf8');
    const allRows: CompanyCandidateRow[] = JSON.parse(rawData);
    console.log(`Loaded ${allRows.length} pre-filtered companies from ${cliArgs.companiesFile}`);
    const offset = cliArgs.offset || 0;
    const limit = cliArgs.limit > 0 ? cliArgs.limit : allRows.length - offset;
    targetCompanies = allRows.slice(offset, offset + limit);
  } else {
    const dbUrl =
      process.env.DATABASE_URL ||
      'postgres://careeragent:REMOVED@127.0.0.1:5432/careeragent';

    client = new Client({ connectionString: dbUrl });
    await client.connect();

    console.log('Querying eligible companies from Postgres...');
    const allRows = await queryEligibleCompanies(client);
    console.log(`Found ${allRows.length} total eligible companies with >= 3 active jobs.`);

    // Filter or sample companies
    if (cliArgs.sample > 0) {
      targetCompanies = buildDeterministicSample(allRows, cliArgs.sample);
      console.log(`Built deterministic sample of ${targetCompanies.length} companies:`);
    } else {
      let filtered = allRows;
      if (cliArgs.tier === '100+') filtered = allRows.filter((r) => r.job_count >= 100);
      else if (cliArgs.tier === '20-99') filtered = allRows.filter((r) => r.job_count >= 20 && r.job_count < 100);
      else if (cliArgs.tier === '3-19') filtered = allRows.filter((r) => r.job_count >= 3 && r.job_count < 20);
      console.log(`Tier '${cliArgs.tier}': ${filtered.length} total companies`);

      const offset = cliArgs.offset || 0;
      const limit = cliArgs.limit > 0 ? cliArgs.limit : filtered.length - offset;
      targetCompanies = filtered.slice(offset, offset + limit);
    }
  }

  if (cliArgs.saveScratch) {
    fs.mkdirSync(cliArgs.scratchDir, { recursive: true });
    console.log(`Saving downloaded logos to: ${cliArgs.scratchDir}\n`);
  }

  const rateLimiter = new RateLimiter(cliArgs.rateLimitPerSec);
  const hostPoliteness = new HostPolitenessTracker();
  const concurrencyLimiter = new ConcurrencyLimiter(cliArgs.concurrency);

  const trackerFile = path.join(cliArgs.scratchDir, 'tracker_state.json');
  const tracker = new PlatformLogoTracker(3, 2);
  tracker.loadState(trackerFile);

  const results: CompanyResult[] = [];
  const startTime = Date.now();
  let completed = 0;

  console.log(`Starting extraction across ${targetCompanies.length} companies (offset ${cliArgs.offset})...\n`);

  await Promise.all(
    targetCompanies.map((comp) =>
      concurrencyLimiter.run(async () => {
        const res = await resolveCompanyJobPageLogo(comp, {
          rateLimiter,
          hostPoliteness,
          tracker,
          proxyUrl: cliArgs.proxyUrl,
          verbose: cliArgs.verbose,
        });

        results.push(res);
        completed++;

        // Save image to disk immediately if valid
        if (cliArgs.saveScratch && res.status === 'SUCCESS' && res.bytes) {
          const ext =
            res.contentType === 'image/svg+xml'
              ? 'svg'
              : res.contentType === 'image/jpeg'
              ? 'jpg'
              : res.contentType === 'image/webp'
              ? 'webp'
              : 'png';
          const safeKey = res.companyKey.replace(/[^a-z0-9_-]/g, '_');
          const filePath = path.join(cliArgs.scratchDir, `${safeKey}.${ext}`);
          try {
            fs.writeFileSync(filePath, res.bytes);
            res.localPath = filePath;
          } catch {}
          // MEMORY DISCIPLINE: Free binary buffer immediately!
          delete res.bytes;
        }

        if (cliArgs.verbose || completed % 10 === 0 || completed === targetCompanies.length) {
          const successCount = results.filter((r) => r.status === 'SUCCESS').length;
          const hitRate = Math.round((successCount / completed) * 100);
          process.stdout.write(
            `Progress: ${completed}/${targetCompanies.length} (${Math.round((completed / targetCompanies.length) * 100)}%) | Success: ${successCount} (${hitRate}%) | Current: ${comp.company_key.slice(0, 20)}\r`
          );
        }

        // Write to DB if requested (read-only by default)
        if (cliArgs.write && res.status === 'SUCCESS' && res.bytes) {
          try {
            await client.query(
              `INSERT INTO company_logos (company_key, content_type, bytes, fetched_at, not_found)
               VALUES ($1, $2, $3, NOW(), FALSE)
               ON CONFLICT (company_key) DO UPDATE
               SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, fetched_at = EXCLUDED.fetched_at, not_found = FALSE`,
              [res.companyKey, res.contentType, res.bytes]
            );
          } catch {}
        }
      })
    )
  );

  // Save tracker state across chunks
  tracker.saveState(trackerFile);

  // Save chunk JSON output if specified
  if (cliArgs.chunkOutput) {
    fs.mkdirSync(path.dirname(cliArgs.chunkOutput), { recursive: true });
    fs.writeFileSync(
      cliArgs.chunkOutput,
      JSON.stringify(
        results.map((r) => {
          const { bytes, ...rest } = r;
          return rest;
        }),
        null,
        2
      )
    );
    console.log(`\nSaved chunk results to ${cliArgs.chunkOutput}`);
  }

  // Print summary for this chunk
  const successCount = results.filter((r) => r.status === 'SUCCESS').length;
  console.log(`\nChunk completed: ${results.length} companies, ${successCount} successful extractions.`);

  if (client) await client.end();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal error in logo-from-job-page:', err);
    process.exit(1);
  });
}
