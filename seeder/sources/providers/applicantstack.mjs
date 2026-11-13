// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// ApplicantStack provider — adapts ApplicantStack career sites.
// Endpoint:
//   https://<tenant>.applicantstack.com/x/openings (paged with ?pge=N, 100 rows per page)
// Postings linked as /x/detail/<id>.
// Detail page carries schema.org JobPosting in application/ld+json.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const TENANT_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const INTER_REQUEST_DELAY_MS = 500;
const MAX_PAGES = 50;

export function assertApplicantStackUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`applicantstack: forbidden url protocol/port: ${url}`);
  if (!u.hostname.toLowerCase().endsWith('.applicantstack.com')) {
    throw new Error(`applicantstack: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves tenant slug from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveApplicantStackTenant(entry) {
  if (entry?.applicantstack?.tenant && TENANT_RE.test(String(entry.applicantstack.tenant))) {
    return String(entry.applicantstack.tenant).trim().toLowerCase();
  }
  if (typeof entry?.board === 'string' && TENANT_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      const host = u.hostname.toLowerCase();
      if (host.endsWith('.applicantstack.com')) {
        const sub = host.replace(/\.applicantstack\.com$/, '');
        if (TENANT_RE.test(sub) && sub !== 'www' && sub !== 'www2' && sub !== 'public') {
          return sub;
        }
      }
    } catch {}
  }
  return null;
}

/**
 * Parses listing HTML.
 * @param {string} html
 * @param {string} tenant
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null }}
 */
export function parseApplicantStackListing(html, tenant, company) {
  if (typeof html !== 'string' || !html) return { jobs: [], total: null };

  const jobs = [];
  const seen = new Set();

  const linkRe = /<a\b[^>]*href=["']([^"']*\/x\/detail\/([A-Za-z0-9_-]+))["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html))) {
    const rawHref = m[1];
    const id = m[2];
    const rawTitle = m[3];

    const safeUrl = `https://${tenant}.applicantstack.com/x/detail/${id}`;
    if (seen.has(safeUrl)) continue;
    seen.add(safeUrl);

    const title = decodeEntities(rawTitle.replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;

    jobs.push({
      title,
      url: safeUrl,
      company,
    });
  }

  // Parse pager total: "Showing 1 - 100 of 282"
  let total = null;
  const pagerMatch = /class=["']tablepager["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  if (pagerMatch) {
    const ofMatch = /\bof\s+(\d+)/i.exec(pagerMatch[1]);
    if (ofMatch) total = parseInt(ofMatch[1], 10);
  }

  return { jobs, total };
}

export function parseApplicantStackDetail(html) {
  if (typeof html !== 'string' || !html) return null;

  const ldMatch = html.match(/<script type=["']application\/ld\+json["']>([\s\S]*?)<\/script>/i);
  if (!ldMatch) return null;

  try {
    const data = JSON.parse(ldMatch[1]);
    const description = data.description ? htmlToText(data.description) : '';

    let location = '';
    const loc = data.jobLocation;
    if (loc) {
      const addr = loc.address;
      if (addr) {
        const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean);
        location = parts.map(s => String(s).trim()).join(', ');
      }
    }

    let postedAt;
    if (data.datePosted) {
      const ts = Date.parse(data.datePosted);
      if (!Number.isNaN(ts)) postedAt = ts;
    }

    return { description, location, postedAt };
  } catch {
    return null;
  }
}

/** @type {Provider} */
export default {
  id: 'applicantstack',

  detect(entry) {
    const tenant = resolveApplicantStackTenant(entry);
    if (!tenant) return null;
    return { url: `https://${tenant}.applicantstack.com/x/openings` };
  },

  async fetch(entry, ctx) {
    const tenant = resolveApplicantStackTenant(entry);
    if (!tenant) {
      throw new Error(`applicantstack: cannot derive tenant for ${entry.name} — provide board "<tenant>" or careers_url matching https://<tenant>.applicantstack.com`);
    }

    const allJobs = [];
    const seenUrls = new Set();
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES;

    for (let page = 1; page <= ctxCap; page++) {
      if (page > 1) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const listingUrl = assertApplicantStackUrl(
        page === 1
          ? `https://${tenant}.applicantstack.com/x/openings`
          : `https://${tenant}.applicantstack.com/x/openings?pge=${page}`
      );

      const html = await fetchTextWithRetry(ctx, listingUrl, {
        headers: { accept: 'text/html' },
        redirect: 'error',
      });

      const { jobs, total } = parseApplicantStackListing(html, tenant, entry.name);
      for (const j of jobs) {
        if (!seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          allJobs.push(j);
        }
      }

      if (total !== null && allJobs.length >= total) break;
      if (jobs.length === 0) break;
    }

    // Detail hydration
    const fetchDetails = entry?.applicantstack?.fetchDetails !== false;
    const detailLimit = entry?.applicantstack?.detailLimit || 25;
    if (fetchDetails) {
      const targets = allJobs.slice(0, detailLimit);
      for (const job of targets) {
        await sleep(INTER_REQUEST_DELAY_MS, ctx);
        try {
          const detailUrl = assertApplicantStackUrl(job.url);
          const detailHtml = await fetchTextWithRetry(ctx, detailUrl, {
            headers: { accept: 'text/html' },
            redirect: 'error',
          });
          const detail = parseApplicantStackDetail(detailHtml);
          if (detail) {
            if (detail.description) job.description = detail.description;
            if (detail.location) job.location = detail.location;
            if (detail.postedAt) job.postedAt = detail.postedAt;
          }
        } catch {}
      }
    }

    return allJobs;
  },
};
