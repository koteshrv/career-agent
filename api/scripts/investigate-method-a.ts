import fs from 'fs';
import { Client } from 'pg';
import { isAtsOrAggregatorHost, extractDomainFromUrl, looselyMatchesCompany } from '../src/logos';

const DATABASE_URL = process.env.DATABASE_URL || 'postgres://careeragent:REMOVED@127.0.0.1:5432/careeragent';

// Mail providers to drop
export const FREE_MAIL_PROVIDERS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.co.uk',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'zoho.com',
  'yandex.com',
  'mail.com',
  'gmx.com',
  'fastmail.com',
  'rediffmail.com',
]);

// Generic web / social / tool hosts to drop
export const GENERIC_AND_SOCIAL_DOMAINS = new Set([
  'google.com',
  'youtube.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'github.com',
  'gitlab.com',
  'slack.com',
  'discord.com',
  'discord.gg',
  'telegram.org',
  't.me',
  'whatsapp.com',
  'zoom.us',
  'medium.com',
  'substack.com',
  'calendly.com',
  'loom.com',
  'notion.so',
  'notion.site',
  'figma.com',
  'canva.com',
  'typeform.com',
  'airtable.com',
  'w3.org',
  'schema.org',
  'wordpress.org',
  'wordpress.com',
  'wix.com',
  'squarespace.com',
  'webflow.com',
  'bit.ly',
  'tinyurl.com',
  'goo.gl',
  'apple.com',
  'apps.apple.com',
  'play.google.com',
  'maps.google.com',
  'wikipedia.org',
  'eeoc.gov',
  'dol.gov',
  'justice.gov',
  'sec.gov',
  'gov.uk',
]);

export function cleanDomain(rawHost: string): string | null {
  if (!rawHost) return null;
  let host = rawHost.toLowerCase().trim();
  // strip protocol and path if passed
  host = host.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  host = host.replace(/^www\./, '');
  if (!host || host.includes(' ') || !host.includes('.')) return null;
  // check IP
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  // check TLD length
  const parts = host.split('.');
  if (parts.length < 2) return null;
  const tld = parts[parts.length - 1];
  if (!tld || tld.length < 2 || !/^[a-z]+$/.test(tld)) return null;

  // Drop ATS / aggregator
  if (isAtsOrAggregatorHost(host)) return null;

  // Drop mail providers
  for (const m of FREE_MAIL_PROVIDERS) {
    if (host === m || host.endsWith('.' + m)) return null;
  }

  // Drop generic / social
  for (const g of GENERIC_AND_SOCIAL_DOMAINS) {
    if (host === g || host.endsWith('.' + g)) return null;
  }

  return host;
}

const URL_REGEX = /https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/[^\s"<>'\)\]]*)?/gi;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
const ABOUT_LINK_REGEX = /\[([^\]]*(?:about|website|company|home|visit)[^\]]*)\]\((https?:\/\/[^\s\)]+)\)/gi;

export interface ExtractedSignals {
  aboutLinks: string[];
  descriptionUrls: string[];
  applyEmails: string[];
  metadataUrls: string[];
}

export function extractSignalsFromJob(job: {
  raw_description?: string | null;
  cleaned_description?: string | null;
  structured_metadata?: any;
}): ExtractedSignals {
  const result: ExtractedSignals = {
    aboutLinks: [],
    descriptionUrls: [],
    applyEmails: [],
    metadataUrls: [],
  };

  const texts = [job.raw_description || '', job.cleaned_description || ''];
  for (const text of texts) {
    if (!text) continue;

    // 1. Check about / website markdown links
    let match: RegExpExecArray | null;
    ABOUT_LINK_REGEX.lastIndex = 0;
    while ((match = ABOUT_LINK_REGEX.exec(text)) !== null) {
      const url = match[2];
      const dom = cleanDomain(url);
      if (dom) result.aboutLinks.push(dom);
    }

    // 2. Check all URLs in description
    URL_REGEX.lastIndex = 0;
    while ((match = URL_REGEX.exec(text)) !== null) {
      const url = match[0];
      const dom = cleanDomain(url);
      if (dom) result.descriptionUrls.push(dom);
    }

    // 3. Check emails in description
    EMAIL_REGEX.lastIndex = 0;
    while ((match = EMAIL_REGEX.exec(text)) !== null) {
      const host = match[1];
      const dom = cleanDomain(host);
      if (dom) result.applyEmails.push(dom);
    }
  }

  // 4. Check structured_metadata
  if (job.structured_metadata && typeof job.structured_metadata === 'object') {
    const meta = job.structured_metadata;
    // Check known potential fields
    const candidates = [
      meta.company_website,
      meta.website,
      meta.url,
      meta.company_url,
      meta.apply_url,
      meta.source_url,
    ];
    for (const c of candidates) {
      if (typeof c === 'string') {
        const dom = cleanDomain(c);
        if (dom) result.metadataUrls.push(dom);
      }
    }
  }

  return result;
}

async function main() {
  const sample = JSON.parse(fs.readFileSync('./scratch/ats-sample-200.json', 'utf8'));
  console.log(`Loaded ${sample.length} companies from sample.`);

  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  let discoveredCount = 0;
  const discovered: Array<{
    company_key: string;
    job_count: number;
    discovered_domain: string;
    source: string;
    frequency: number;
    total_jobs_sampled: number;
    breakdown: {
      aboutLinks: number;
      applyEmails: number;
      descriptionUrls: number;
      metadataUrls: number;
    };
  }> = [];

  for (let idx = 0; idx < sample.length; idx++) {
    const item = sample[idx];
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
    `, [item.company_key]);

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
      for (const d of signals.descriptionUrls) {
        uniqueInJob.add(d);
        const cur = domainCounts.get(d) || { count: 0, about: 0, email: 0, desc: 0, meta: 0 };
        cur.desc++;
        domainCounts.set(d, cur);
      }
      for (const d of signals.metadataUrls) {
        uniqueInJob.add(d);
        const cur = domainCounts.get(d) || { count: 0, about: 0, email: 0, desc: 0, meta: 0 };
        cur.meta++;
        domainCounts.set(d, cur);
      }

      for (const d of uniqueInJob) {
        const cur = domainCounts.get(d)!;
        cur.count++;
      }
    }

    if (domainCounts.size > 0) {
      // Sort candidates:
      // Weighting: about links (10x) + email (5x) + metadata (3x) + frequency
      const sorted = [...domainCounts.entries()].sort((a, b) => {
        const scoreA = a[1].about * 10 + a[1].email * 5 + a[1].meta * 3 + a[1].count;
        const scoreB = b[1].about * 10 + b[1].email * 5 + b[1].meta * 3 + b[1].count;
        return scoreB - scoreA;
      });

      const top = sorted[0];
      let source = 'job_desc_url';
      if (top[1].about > 0) source = 'job_about_link';
      else if (top[1].email > 0) source = 'job_apply_email';
      else if (top[1].meta > 0) source = 'job_metadata';

      discovered.push({
        company_key: item.company_key,
        job_count: item.job_count,
        discovered_domain: top[0],
        source,
        frequency: top[1].count,
        total_jobs_sampled: jobsRes.rows.length,
        breakdown: {
          aboutLinks: top[1].about,
          applyEmails: top[1].email,
          descriptionUrls: top[1].desc,
          metadataUrls: top[1].meta,
        },
      });
      discoveredCount++;
    }
  }

  console.log(`\nMethod (a) Results:`);
  console.log(`Total sample size: ${sample.length}`);
  console.log(`Discovered domains: ${discoveredCount} / ${sample.length} (${(discoveredCount / sample.length * 100).toFixed(1)}% coverage)`);

  const sourceCounts: Record<string, number> = {};
  for (const d of discovered) {
    sourceCounts[d.source] = (sourceCounts[d.source] || 0) + 1;
  }
  console.log(`Sources:`, sourceCounts);

  fs.writeFileSync('./scratch/method-a-results.json', JSON.stringify(discovered, null, 2));
  console.log(`Saved results to ./scratch/method-a-results.json`);

  await client.end();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
