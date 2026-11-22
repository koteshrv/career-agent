import fs from 'fs';
import { Client } from 'pg';
import { isAtsOrAggregatorHost, looselyMatchesCompany, fetchHomepageMeta } from '../src/logos';
import { cleanDomain, extractSignalsFromJob } from '../src/domainDiscovery';

const DATABASE_URL = process.env.DATABASE_URL || 'postgres://careeragent:REMOVED@172.18.0.5:5432/careeragent';

interface SampleCompany {
  company_key: string;
  job_count: number;
  sample_urls: string[];
  sample_apply_urls: string[];
  ats_providers: string[];
}

export interface CandidateResult {
  company_key: string;
  domain: string;
  source: string;
  confidence: 'high' | 'medium' | 'low';
  validation: {
    passed: boolean;
    reason: string;
    pageTitle?: string;
    ogSiteName?: string;
  };
}

async function discoverAtsApi(comp: SampleCompany): Promise<{ domain: string; source: string } | null> {
  const urls = [...comp.sample_urls, ...comp.sample_apply_urls];

  // 1. Workable
  if (comp.ats_providers.includes('workable')) {
    for (const rawUrl of urls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('workable.com')) continue;
        let subdomain: string | null = null;
        const match = parsed.pathname.match(/^\/([a-zA-Z0-9_-]+)\/j\//);
        if (match && match[1] !== 'j') {
          subdomain = match[1];
        } else if (parsed.pathname.startsWith('/j/')) {
          const headRes = await fetch(rawUrl, { method: 'GET', redirect: 'manual' }).catch(() => null);
          const loc = headRes?.headers.get('location');
          if (loc) {
            const locMatch = loc.match(/^\/([a-zA-Z0-9_-]+)\/j\//);
            if (locMatch) subdomain = locMatch[1];
          }
        }

        if (subdomain) {
          const res = await fetch(`https://apply.workable.com/api/v1/accounts/${subdomain}`).catch(() => null);
          if (res && res.status === 200) {
            const data: any = await res.json().catch(() => null);
            if (data?.url) {
              const dom = cleanDomain(data.url);
              if (dom) return { domain: dom, source: 'discovered:ats_workable' };
            }
          }
        }
      } catch {}
    }
  }

  // 2. Teamtailor
  if (comp.ats_providers.includes('teamtailor')) {
    for (const rawUrl of urls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('teamtailor.com')) continue;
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
  if (comp.ats_providers.includes('personio')) {
    for (const rawUrl of urls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('personio.')) continue;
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
  if (comp.ats_providers.includes('recruitee')) {
    for (const rawUrl of urls) {
      try {
        const parsed = new URL(rawUrl);
        if (!parsed.hostname.includes('recruitee.com')) continue;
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

async function discoverJobData(
  client: Client,
  companyKey: string
): Promise<{ domain: string; source: string; confidence: 'high' | 'medium' | 'low'; frequency: number } | null> {
  const jobsRes = await client.query<{
    raw_description: string | null;
    cleaned_description: string | null;
    structured_metadata: any;
  }>(`
    SELECT raw_description, cleaned_description, structured_metadata
    FROM jobs
    WHERE lower(trim(company)) = $1 AND status = 'active' AND is_flagged = false
    ORDER BY posted_at DESC NULLS LAST, created_at DESC
    LIMIT 10
  `, [companyKey]);

  const domainCounts = new Map<string, { count: number; about: number; email: number; desc: number; meta: number }>();

  for (const job of jobsRes.rows) {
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

  if (domainCounts.size === 0) return null;

  // Rank domains: about links (10x), apply emails (5x), metadata (3x), description (1x)
  const sorted = [...domainCounts.entries()].sort((a, b) => {
    const scoreA = a[1].about * 10 + a[1].email * 5 + a[1].meta * 3 + a[1].count;
    const scoreB = b[1].about * 10 + b[1].email * 5 + b[1].meta * 3 + b[1].count;
    return scoreB - scoreA;
  });

  const [topDomain, stats] = sorted[0];

  let source = 'discovered:job_desc';
  let confidence: 'high' | 'medium' | 'low' = 'low';

  if (stats.about > 0) {
    source = 'discovered:job_about_link';
    confidence = 'high';
  } else if (stats.email >= 2) {
    source = 'discovered:job_apply_email';
    confidence = 'high';
  } else if (stats.email === 1) {
    source = 'discovered:job_apply_email';
    confidence = 'medium';
  } else if (stats.meta > 0) {
    source = 'discovered:job_metadata';
    confidence = 'medium';
  } else if (stats.count >= 2) {
    source = 'discovered:job_desc';
    confidence = 'medium';
  }

  return { domain: topDomain, source, confidence, frequency: stats.count };
}

async function main() {
  const sample: SampleCompany[] = JSON.parse(fs.readFileSync('./scratch/ats-sample-200.json', 'utf8'));
  console.log(`Analyzing combined pipeline on 200 sample companies...`);

  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  const candidates: Array<{
    company_key: string;
    domain: string;
    source: string;
    confidence: 'high' | 'medium' | 'low';
  }> = [];

  // Track domain occurrences across companies to reject shared domains claimed by >3 companies
  const domainToCompanies = new Map<string, Set<string>>();

  let httpRequests = 0;

  for (let i = 0; i < sample.length; i++) {
    const comp = sample[i];

    // Priority 1: ATS public board endpoint
    let candidate = await discoverAtsApi(comp);
    let confidence: 'high' | 'medium' | 'low' = 'high';

    if (candidate) {
      httpRequests += 2;
    } else {
      // Priority 2: Mine our own job data
      const fromJob = await discoverJobData(client, comp.company_key);
      if (fromJob) {
        candidate = { domain: fromJob.domain, source: fromJob.source };
        confidence = fromJob.confidence;
      }
    }

    if (candidate) {
      candidates.push({
        company_key: comp.company_key,
        domain: candidate.domain,
        source: candidate.source,
        confidence,
      });

      const set = domainToCompanies.get(candidate.domain) || new Set();
      set.add(comp.company_key);
      domainToCompanies.set(candidate.domain, set);
    }

    if ((i + 1) % 20 === 0) {
      console.log(`Processed ${i + 1}/${sample.length} companies, candidates found: ${candidates.length}...`);
    }
  }

  console.log(`\nInitial candidates found: ${candidates.length} / ${sample.length}`);

  // Now apply Method (c) Validation Guard:
  // 1. Shared domain check: reject domains claimed by > 3 companies
  // 2. Fetch homepage <title> / og:site_name and verify with looselyMatchesCompany
  console.log(`Applying Method (c) validation guard...`);
  const finalResults: CandidateResult[] = [];
  let passedCount = 0;
  let rejectedSharedCount = 0;
  let rejectedTitleMismatchCount = 0;
  let fetchFailedCount = 0;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const claimingCompanies = domainToCompanies.get(c.domain);

    // Guard 1: Shared domain check (>3 companies)
    if (claimingCompanies && claimingCompanies.size > 3) {
      rejectedSharedCount++;
      finalResults.push({
        ...c,
        validation: {
          passed: false,
          reason: `shared_domain_claimed_by_${claimingCompanies.size}_companies`,
        },
      });
      continue;
    }

    // Guard 2: Homepage title / og:site_name match
    httpRequests++;
    const meta = await fetchHomepageMeta(c.domain, { timeoutMs: 4000 }).catch(() => null);

    if (!meta || (!meta.title && !meta.ogSiteName)) {
      fetchFailedCount++;
      // If ATS API returned it with high confidence (e.g. Workable API direct field), allow if domain looks like company
      const matches = looselyMatchesCompany(c.company_key, c.domain);
      if (c.source.startsWith('discovered:ats_workable') && matches) {
        passedCount++;
        finalResults.push({
          ...c,
          validation: {
            passed: true,
            reason: 'ats_official_fallback',
          },
        });
      } else {
        finalResults.push({
          ...c,
          validation: {
            passed: false,
            reason: 'homepage_meta_fetch_failed',
          },
        });
      }
      continue;
    }

    const titleMatch =
      looselyMatchesCompany(c.company_key, meta.title || '') ||
      looselyMatchesCompany(c.company_key, meta.ogSiteName || '');

    if (titleMatch) {
      passedCount++;
      finalResults.push({
        ...c,
        validation: {
          passed: true,
          reason: 'title_match',
          pageTitle: meta.title,
          ogSiteName: meta.ogSiteName,
        },
      });
    } else {
      rejectedTitleMismatchCount++;
      finalResults.push({
        ...c,
        validation: {
          passed: false,
          reason: `title_mismatch (title: "${meta.title || ''}", og: "${meta.ogSiteName || ''}")`,
          pageTitle: meta.title,
          ogSiteName: meta.ogSiteName,
        },
      });
    }

    await new Promise(r => setTimeout(r, 100)); // polite delay
  }

  console.log(`\n=== Validation Summary ===`);
  console.log(`Initial Candidates: ${candidates.length} / ${sample.length} (${(candidates.length / sample.length * 100).toFixed(1)}%)`);
  console.log(`Passed Validation: ${passedCount} / ${sample.length} (${(passedCount / sample.length * 100).toFixed(1)}% net coverage)`);
  console.log(`Rejected (Shared domain >3): ${rejectedSharedCount}`);
  console.log(`Rejected (Title mismatch): ${rejectedTitleMismatchCount}`);
  console.log(`Fetch failed: ${fetchFailedCount}`);
  console.log(`Total HTTP requests needed: ${httpRequests}`);

  fs.writeFileSync('./scratch/combined-results.json', JSON.stringify(finalResults, null, 2));
  console.log(`Saved combined results to ./scratch/combined-results.json`);

  await client.end();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
