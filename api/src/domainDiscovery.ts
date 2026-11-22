import { isAtsOrAggregatorHost, looselyMatchesCompany } from './logos';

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

export const GENERIC_AND_SOCIAL_DOMAINS = new Set([
  'google.com',
  'googleapis.com',
  'gstatic.com',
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
  'cloudflare.com',
  'jsdelivr.net',
  'unpkg.com',
  'amazonaws.com',
  'azure.com',
  'eeoc.gov',
  'dol.gov',
  'justice.gov',
  'sec.gov',
  'gov.uk',
]);

/**
 * Normalizes host/URL string into a clean lowercase domain, or returns null if invalid,
 * an IP literal, an ATS host, free mail provider, or generic/social provider.
 */
export function cleanDomain(rawHost: string | null | undefined): string | null {
  if (!rawHost) return null;
  let host = rawHost.toLowerCase().trim();
  // Strip protocol and path/query/fragment if passed
  host = host.replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');
  host = host.replace(/^www\./, '');
  if (!host || host.includes(' ') || !host.includes('.')) return null;

  // Reject IP literals
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;

  // Check TLD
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

/**
 * Extracts and classifies candidate domain links from raw/cleaned job description and structured metadata.
 */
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

    // 1. Markdown about links
    let match: RegExpExecArray | null;
    ABOUT_LINK_REGEX.lastIndex = 0;
    while ((match = ABOUT_LINK_REGEX.exec(text)) !== null) {
      const dom = cleanDomain(match[2]);
      if (dom) result.aboutLinks.push(dom);
    }

    // 2. All URLs
    URL_REGEX.lastIndex = 0;
    while ((match = URL_REGEX.exec(text)) !== null) {
      const dom = cleanDomain(match[0]);
      if (dom) result.descriptionUrls.push(dom);
    }

    // 3. Emails
    EMAIL_REGEX.lastIndex = 0;
    while ((match = EMAIL_REGEX.exec(text)) !== null) {
      const dom = cleanDomain(match[1]);
      if (dom) result.applyEmails.push(dom);
    }
  }

  // 4. Structured metadata
  if (job.structured_metadata && typeof job.structured_metadata === 'object') {
    const meta = job.structured_metadata;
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

export interface DomainSignalStats {
  count: number;
  about: number;
  email: number;
  desc: number;
  meta: number;
}

export interface RankedDomainResult {
  domain: string;
  source: string;
  confidence: 'high' | 'medium' | 'low';
  frequency: number;
  score: number;
}

/**
 * Ranks domain candidates mined from jobs by weighted signal score.
 * Weights: About link (10), Email (5), Metadata (3), Description URL (1), Frequency (+count).
 */
export function rankDomainCandidates(
  domainCounts: Map<string, DomainSignalStats>
): RankedDomainResult | null {
  if (domainCounts.size === 0) return null;

  const sorted = [...domainCounts.entries()].map(([dom, stats]) => {
    const score = stats.about * 10 + stats.email * 5 + stats.meta * 3 + stats.desc * 1 + stats.count;
    return { dom, stats, score };
  }).sort((a, b) => b.score - a.score);

  const top = sorted[0];
  let source = 'discovered:job_desc';
  let confidence: 'high' | 'medium' | 'low' = 'low';

  if (top.stats.about > 0) {
    source = 'discovered:job_about_link';
    confidence = 'high';
  } else if (top.stats.email >= 2) {
    source = 'discovered:job_apply_email';
    confidence = 'high';
  } else if (top.stats.email === 1) {
    source = 'discovered:job_apply_email';
    confidence = 'medium';
  } else if (top.stats.meta > 0) {
    source = 'discovered:job_metadata';
    confidence = 'medium';
  } else if (top.stats.count >= 2) {
    source = 'discovered:job_desc';
    confidence = 'medium';
  }

  return {
    domain: top.dom,
    source,
    confidence,
    frequency: top.stats.count,
    score: top.score,
  };
}

/**
 * Extracts account subdomain from Workable job URL (e.g. /account/j/xyz -> account).
 */
export function extractWorkableSubdomain(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.includes('workable.com')) return null;
    const match = parsed.pathname.match(/^\/([a-zA-Z0-9_-]+)\/j\//);
    if (match && match[1] !== 'j') {
      return match[1];
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Identifies shared domains claimed by more than maxOwners companies (default 3), to prevent
 * common third-party services or recruiters from being assigned to multiple companies.
 */
export function findOverclaimedDomains(
  pairs: Array<{ companyKey: string; domain: string }>,
  maxOwners = 3
): Set<string> {
  const domainOwners = new Map<string, Set<string>>();
  for (const p of pairs) {
    if (!p.domain) continue;
    const owners = domainOwners.get(p.domain) || new Set<string>();
    owners.add(p.companyKey);
    domainOwners.set(p.domain, owners);
  }

  const rejected = new Set<string>();
  for (const [dom, owners] of domainOwners.entries()) {
    if (owners.size > maxOwners) {
      rejected.add(dom);
    }
  }
  return rejected;
}

/**
 * Enhanced validation guard checking whether domain homepage title or og:site_name loosely matches company.
 * Also handles solid compound names (e.g. "neosnetworks" matching "Neos Networks") and direct token inclusion.
 */
export function validateDomainMatch(
  companyKey: string,
  domain: string,
  title?: string | null,
  ogSiteName?: string | null
): boolean {
  if (!companyKey) return false;

  // 1. Check title and og:site_name via standard looselyMatchesCompany
  if (title && looselyMatchesCompany(companyKey, title)) return true;
  if (ogSiteName && looselyMatchesCompany(companyKey, ogSiteName)) return true;

  // 2. Normalized continuous string check (handles compound words like "neosnetworks" vs "Neos Networks")
  const normCompany = companyKey.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normCompany.length >= 4) {
    if (title) {
      const normTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normTitle.includes(normCompany)) return true;
    }
    if (ogSiteName) {
      const normOg = ogSiteName.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normOg.includes(normCompany)) return true;
    }
  }

  return false;
}
