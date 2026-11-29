// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').Job} Job */

// Shine provider — Indian job portal (operated by HT Media, shine.com).
// Discovers postings through public sitemaps declared in robots.txt
// (https://www.shine.com/index-all-sitemap.xml -> all_jd_*_sitemap.xml)
// and hydrates postings newest-first from schema.org JobPosting JSON-LD.
//
// Strict robots.txt compliance:
// - Disallows /api/*
// - Disallows /jobs/1* (e.g. titles starting with "1")
// - Disallows /jobs/9* (e.g. titles starting with "9")
// - Disallows /jobs/jobs/
// - Crawl-delay: min 3 seconds between requests

import { fetchTextWithRetry, sleep } from './_http.mjs';

const SITEMAP_INDEX_URL = 'https://www.shine.com/index-all-sitemap.xml';
const DEFAULT_MAX_JOBS = 300;
const MIN_CRAWL_DELAY_MS = 3000;

/**
 * Checks whether a given URL is permitted under Shine's robots.txt rules.
 * @param {string} urlStr
 * @returns {boolean}
 */
export function isAllowedByRobots(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== 'www.shine.com' && hostname !== 'shine.com') return false;

  const pathname = parsed.pathname;
  const search = parsed.search || '';

  // robots.txt Disallow rules:
  // Disallow: /myshine/ (Allow: /myshine/login/)
  if (pathname.startsWith('/myshine/') && !pathname.startsWith('/myshine/login/')) return false;

  // Disallow: /*?type=amp
  if (parsed.searchParams.get('type') === 'amp') return false;

  // Disallow: /*/disclaimer
  if (pathname.endsWith('/disclaimer') || pathname.includes('/disclaimer/')) return false;

  // Disallow: /jobs/jobs/
  if (pathname.startsWith('/jobs/jobs/')) return false;

  // Disallow: /job-search/simple/
  if (pathname.startsWith('/job-search/simple/')) return false;

  // Disallow: /course/*
  if (pathname.startsWith('/course/')) return false;

  // Disallow: /jobs/1* (matches paths starting with /jobs/1)
  if (pathname.startsWith('/jobs/1')) return false;

  // Disallow: /jobs/9* (matches paths starting with /jobs/9)
  if (pathname.startsWith('/jobs/9')) return false;

  // Disallow: /['blog/*
  if (pathname.startsWith("/['blog/")) return false;

  // Disallow: /api/*
  if (pathname.startsWith('/api/')) return false;

  // Disallow: /job-search/*?jd_cname=*
  if (pathname.startsWith('/job-search/') && parsed.searchParams.has('jd_cname')) return false;

  // Disallow: /job-search/similar/?jobid=*
  if (pathname.startsWith('/job-search/similar/') && parsed.searchParams.has('jobid')) return false;

  // Disallow: /blog/category/live-blog?*
  if (pathname.startsWith('/blog/category/live-blog') && search.length > 1) return false;

  // Disallow: /blog/tags/*
  if (pathname.startsWith('/blog/tags/')) return false;

  // Disallow: /*?rect=*
  if (parsed.searchParams.has('rect')) return false;

  // Disallow: /1198510/
  if (pathname.startsWith('/1198510/')) return false;

  // Disallow: /*?*vendorid=*
  if (parsed.searchParams.has('vendorid')) return false;

  // Disallow: /featuredcompanystats/
  if (pathname.startsWith('/featuredcompanystats/')) return false;

  // Disallow: /lookup/
  if (pathname.startsWith('/lookup/')) return false;

  // Disallow: /job-search/similar/
  if (pathname.startsWith('/job-search/similar/')) return false;

  // Disallow: /unsubscribe/
  if (pathname.startsWith('/unsubscribe/')) return false;

  // Disallow: */?akamai_redirect=1*
  if (parsed.searchParams.get('akamai_redirect') === '1') return false;

  return true;
}

/**
 * Extracts and sorts job sitemaps from sitemap index XML.
 * Sitemaps are ranked newest-first based on all_jd_{N}_sitemap.xml index.
 * @param {string} xml
 * @returns {string[]}
 */
export function parseSitemapIndex(xml) {
  if (!xml || typeof xml !== 'string') return [];
  const matches = [...xml.matchAll(/<sitemap>[\s\S]*?<loc>(.*?)<\/loc>[\s\S]*?<\/sitemap>/gi)];
  const items = [];

  for (const m of matches) {
    const loc = m[1]?.trim();
    if (!loc) continue;
    // We only want job detail sitemaps (all_jd_*.xml or all_jd.xml)
    const jdMatch = loc.match(/\/all_jd(?:_(\d+))?_sitemap\.xml$/i);
    if (jdMatch) {
      const num = jdMatch[1] ? parseInt(jdMatch[1], 10) : 0;
      items.push({ loc, num });
    }
  }

  // Sort descending by index (e.g. 20, 19, ... 1, 0)
  items.sort((a, b) => b.num - a.num);
  return items.map(item => item.loc);
}

/**
 * Parses job URLs and lastmod timestamps from a job sitemap XML,
 * filtering out any robots-disallowed URLs and sorting newest-first.
 * @param {string} xml
 * @returns {{ loc: string, lastmod?: string }[]}
 */
export function parseJobSitemap(xml) {
  if (!xml || typeof xml !== 'string') return [];
  const entries = [...xml.matchAll(/<url>[\s\S]*?<loc>(.*?)<\/loc>(?:[\s\S]*?<lastmod>(.*?)<\/lastmod>)?[\s\S]*?<\/url>/gi)];
  const results = [];

  for (const m of entries) {
    const loc = m[1]?.trim();
    const lastmod = m[2]?.trim();
    if (!loc) continue;
    if (!isAllowedByRobots(loc)) continue;
    results.push({ loc, lastmod });
  }

  // Sitemaps append newly published jobs at the bottom.
  // Sort descending by parsed lastmod timestamp; if equal/missing, reverse document order.
  results.sort((a, b) => {
    const timeA = a.lastmod ? Date.parse(a.lastmod) : 0;
    const timeB = b.lastmod ? Date.parse(b.lastmod) : 0;
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
      return timeB - timeA;
    }
    return 0; // retain relative order (caller reverses if needed)
  });

  // If no lastmod dates differed, reverse to get newest-first
  const hasDistinctDates = results.length > 1 && results[0].lastmod !== results[results.length - 1].lastmod;
  if (!hasDistinctDates) {
    results.reverse();
  }

  return results;
}

/**
 * Extracts schema.org JobPosting metadata from HTML string.
 * @param {string} html
 * @param {string} url
 * @param {string} [defaultCompany]
 * @returns {Job | null}
 */
export function extractJobPosting(html, url, defaultCompany = 'Shine') {
  if (!html || typeof html !== 'string') return null;

  const scriptMatches = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  let posting = null;

  for (const m of scriptMatches) {
    try {
      const data = JSON.parse(m[1]);
      const list = [
        data,
        ...(Array.isArray(data) ? data : []),
        ...(Array.isArray(data?.['@graph']) ? data['@graph'] : []),
      ];
      for (const node of list) {
        if (!node || typeof node !== 'object') continue;
        const type = node['@type'];
        if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) {
          posting = node;
          break;
        }
      }
      if (posting) break;
    } catch {
      continue;
    }
  }

  if (!posting) return null;

  const rawTitle = typeof posting.title === 'string' ? posting.title.trim() : '';
  if (!rawTitle) return null;

  // Extract Company
  let company = defaultCompany;
  if (typeof posting.hiringOrganization?.name === 'string' && posting.hiringOrganization.name.trim()) {
    company = posting.hiringOrganization.name.trim();
  }

  // Extract Location
  let location = '';
  const locRaw = posting.jobLocation;
  const locList = Array.isArray(locRaw) ? locRaw : (locRaw ? [locRaw] : []);
  const places = [];
  for (const loc of locList) {
    const addr = loc?.address || loc;
    if (addr && typeof addr === 'object') {
      const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry]
        .map(v => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean);
      if (parts.length > 0) places.push(parts.join(', '));
    }
  }
  if (places.length > 0) {
    location = [...new Set(places)].join('; ');
  }

  // Extract Posted Date
  let postedAt;
  if (typeof posting.datePosted === 'string' && posting.datePosted) {
    const ts = Date.parse(posting.datePosted);
    if (Number.isFinite(ts) && ts > 0) postedAt = ts;
  }

  // Extract Description
  const description = typeof posting.description === 'string' ? posting.description.trim() : undefined;

  /** @type {Job} */
  const job = {
    title: rawTitle,
    url,
    company,
    location,
    postedAt,
    ...(description ? { description } : {}),
  };

  // Work Mode detection
  if (
    posting.jobLocationType === 'TELECOMMUTE' ||
    /remote/i.test(location) ||
    /remote/i.test(rawTitle)
  ) {
    job.workMode = 'remote';
  }

  return job;
}

/** @type {Provider} */
export default {
  id: 'shine',

  detect(entry) {
    if (entry?.provider === 'shine') {
      return { url: 'https://www.shine.com' };
    }
    const raw = entry?.careers_url || entry?.url || entry?.api;
    if (typeof raw === 'string') {
      try {
        const u = new URL(raw);
        if (u.hostname === 'www.shine.com' || u.hostname === 'shine.com') {
          return { url: 'https://www.shine.com' };
        }
      } catch {
        return null;
      }
    }
    return null;
  },

  async fetch(entry, ctx) {
    const probing = Number(ctx?.maxPages) > 0 || Number(ctx?.maxJobs) > 0;
    const configuredLimit = entry?.max_jobs != null && Number(entry.max_jobs) > 0
      ? Number(entry.max_jobs)
      : DEFAULT_MAX_JOBS;

    const budget = Math.min(
      configuredLimit,
      Number(ctx?.maxJobs) > 0 ? Number(ctx.maxJobs) : (Number(ctx?.maxPages) > 0 ? Number(ctx.maxPages) : Infinity)
    );

    const crawlDelayMs = Math.max(
      MIN_CRAWL_DELAY_MS,
      Number(entry?.crawl_delay_ms) || Number(entry?.shine?.crawl_delay_ms) || 0
    );

    const defaultCompany = entry?.company || entry?.name || 'Shine';

    // 1. Resolve Sitemaps
    let sitemapUrls = [];
    if (entry?.sitemap_url || entry?.shine?.sitemap_url) {
      sitemapUrls = [entry.sitemap_url || entry.shine.sitemap_url];
    } else {
      const indexUrl = entry?.sitemap_index_url || entry?.shine?.sitemap_index_url || SITEMAP_INDEX_URL;
      try {
        const indexXml = await fetchTextWithRetry(ctx, indexUrl, {
          headers: { accept: 'application/xml,text/xml,*/*' },
          redirect: 'error',
        });
        sitemapUrls = parseSitemapIndex(indexXml);
      } catch (err) {
        if (probing) throw err;
        console.warn(`⚠️ shine: failed to fetch sitemap index ${indexUrl} — ${err.message}`);
        return [];
      }
    }

    if (sitemapUrls.length === 0) return [];

    const jobs = [];
    const seen = new Set();
    let requestCount = 0;

    // 2. Iterate sitemaps newest-first
    for (const smUrl of sitemapUrls) {
      if (jobs.length >= budget) break;

      let smXml;
      try {
        smXml = await fetchTextWithRetry(ctx, smUrl, {
          headers: { accept: 'application/xml,text/xml,*/*' },
          redirect: 'error',
        });
      } catch (err) {
        console.warn(`⚠️ shine: failed to fetch sitemap ${smUrl} — ${err.message}`);
        continue;
      }

      const jobItems = parseJobSitemap(smXml);

      // 3. Hydrate postings
      for (const item of jobItems) {
        if (jobs.length >= budget) break;
        if (seen.has(item.loc)) continue;
        seen.add(item.loc);

        // Obey crawl delay between detail page requests
        if (requestCount > 0) {
          await sleep(crawlDelayMs, ctx);
        }
        requestCount++;

        let html;
        try {
          html = await fetchTextWithRetry(ctx, item.loc, {
            headers: {
              accept: 'text/html,application/xhtml+xml',
              'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
            redirect: 'error',
          });
        } catch (err) {
          console.warn(`⚠️ shine: failed to fetch posting ${item.loc} — ${err.message}`);
          continue;
        }

        const job = extractJobPosting(html, item.loc, defaultCompany);
        if (job) {
          jobs.push(job);
        }
      }
    }

    return jobs;
  },
};
