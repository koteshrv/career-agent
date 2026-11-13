// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Dayforce provider — adapts Dayforce (Ceridian) career sites.
// Served from `jobs.dayforcehcm.com/<culture>/<tenant>/<site>`.
//
// The search API is `POST /api/geo/<tenant>/jobposting/search` guarded by NextAuth's
// double-submit CSRF pair: a cookie that `GET /api/auth/csrf` sets, whose token
// must be echoed in the `X-CSRF-TOKEN` header.
// Each listing row includes the full description, eliminating detail requests.

import { fetchJsonWithRetry, fetchResponseWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const BASE_URL = 'https://jobs.dayforcehcm.com';
const DEFAULT_CULTURE = 'en-US';
const PAGE_SIZE = 25;
const DEFAULT_MAX_PAGES = 40;
const INTER_PAGE_DELAY_MS = 500;

function toEpochMs(value) {
  if (value == null || value === '') return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function assertDayforceUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`dayforce: forbidden url protocol/port: ${url}`);
  if (u.hostname.toLowerCase() !== 'jobs.dayforcehcm.com') {
    throw new Error(`dayforce: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Parses tenant, site, culture from entry.board or careers_url.
 * @param {any} entry
 * @returns {{ tenant: string, site: string, culture: string } | null}
 */
export function resolveDayforceBoard(entry) {
  if (entry?.dayforce?.tenant && entry?.dayforce?.site) {
    return {
      tenant: String(entry.dayforce.tenant),
      site: String(entry.dayforce.site),
      culture: String(entry.dayforce.culture || DEFAULT_CULTURE),
    };
  }
  if (typeof entry?.board === 'string') {
    const parts = entry.board.split('/').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        tenant: parts[0],
        site: parts[1],
        culture: parts[2] || DEFAULT_CULTURE,
      };
    }
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.protocol === 'https:' && !u.port && u.hostname.toLowerCase() === 'jobs.dayforcehcm.com') {
        const parts = u.pathname.split('/').filter(Boolean);
        // Possible paths:
        // /<culture>/<tenant>/<site>/...
        // /<tenant>/<site>/...
        if (parts.length >= 3 && /^[a-z]{2}-[a-z]{2}$/i.test(parts[0])) {
          return { culture: parts[0], tenant: parts[1], site: parts[2] };
        } else if (parts.length >= 2) {
          return { culture: DEFAULT_CULTURE, tenant: parts[0], site: parts[1] };
        }
      }
    } catch {}
  }
  return null;
}

export function formatLocations(locations, hasVirtual) {
  const places = [];
  if (Array.isArray(locations)) {
    for (const loc of locations) {
      const parts = [loc?.cityName, loc?.stateCode, loc?.isoCountryCode]
        .map(p => String(p || '').trim())
        .filter(Boolean);
      if (parts.length > 0) places.push(parts.join(', '));
    }
  }
  const unique = [...new Set(places)];
  if (unique.length > 0) return unique.join('; ');
  return hasVirtual ? 'Remote' : '';
}

/**
 * Normalizes Dayforce postings into Job rows.
 * @param {any[]} postings
 * @param {string} company
 * @param {{ tenant: string, site: string, culture: string }} board
 * @returns {import('./_types.js').Job[]}
 */
export function parseDayforceJobs(postings, company, board) {
  if (postings == null) return [];
  if (!Array.isArray(postings)) throw new Error(`dayforce: expected array of jobPostings, got ${typeof postings}`);
  const jobs = [];
  const seen = new Set();
  const { tenant, site, culture } = board;

  for (const row of postings) {
    const title = typeof row?.jobTitle === 'string' ? row.jobTitle.trim() : '';
    if (!title || row?.jobPostingId == null || row?.jobPostingId === 0 || seen.has(row.jobPostingId)) continue;
    const safeId = safeEncodeURIComponent(row.jobPostingId);
    if (safeId === null) continue;
    seen.add(row.jobPostingId);

    const location = formatLocations(row.postingLocations, Boolean(row.hasVirtualLocation));
    const job = {
      title,
      url: `${BASE_URL}/${culture}/${tenant}/${site}/jobs/${safeId}`,
      company,
      location,
      postedAt: toEpochMs(row.postingStartTimestampUTC),
    };
    if (row.jobDescription) {
      const desc = htmlToText(row.jobDescription);
      if (desc) job.description = desc;
    }
    jobs.push(job);
  }
  return jobs;
}

function extractCookieHeader(setCookieStr) {
  if (!setCookieStr) return '';
  return setCookieStr
    .split(/,(?=\s*[a-zA-Z0-9_-]+=)/)
    .map(c => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

// Module-level cached CSRF session
let cachedCsrf = null;

async function getCsrfSession(ctx) {
  if (cachedCsrf) return cachedCsrf;
  const csrfUrl = assertDayforceUrl(`${BASE_URL}/api/auth/csrf`);
  const res = await fetchResponseWithRetry(ctx, csrfUrl, {
    redirect: 'error',
    headers: { accept: 'application/json' },
  });
  const cookieHeader = extractCookieHeader(res.headers.get('set-cookie') || '');
  const data = await res.json();
  const csrfToken = data?.csrfToken;
  if (!csrfToken) throw new Error('dayforce: CSRF bootstrap issued no token');
  cachedCsrf = { cookieHeader, csrfToken };
  return cachedCsrf;
}

/** @type {Provider} */
export default {
  id: 'dayforce',

  detect(entry) {
    const b = resolveDayforceBoard(entry);
    if (!b) return null;
    return { url: `${BASE_URL}/${b.culture}/${b.tenant}/${b.site}` };
  },

  async fetch(entry, ctx) {
    const board = resolveDayforceBoard(entry);
    if (!board) {
      throw new Error(`dayforce: cannot derive tenant/site for ${entry.name} — provide board "tenant/site" or careers_url https://jobs.dayforcehcm.com/<culture>/<tenant>/<site>`);
    }
    const { tenant, site, culture } = board;
    const searchUrl = assertDayforceUrl(`${BASE_URL}/api/geo/${tenant}/jobposting/search`);

    const maxPages = Number.isInteger(entry.max_pages) && entry.max_pages > 0 ? entry.max_pages : DEFAULT_MAX_PAGES;
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pageLimit = Math.min(maxPages, ctxCap);

    let session = await getCsrfSession(ctx);

    const jobs = [];
    const seen = new Set();
    let start = 0;

    for (let page = 0; page < pageLimit; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      const makeRequest = async (sess) => {
        return fetchJsonWithRetry(ctx, searchUrl, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            cookie: sess.cookieHeader,
            'x-csrf-token': sess.csrfToken,
          },
          body: JSON.stringify({
            clientNamespace: tenant,
            jobBoardCode: site,
            cultureCode: culture,
            paginationStart: start,
          }),
        });
      };

      let json;
      try {
        json = await makeRequest(session);
      } catch (err) {
        // If 403, CSRF token may have expired — re-mint once and retry
        if (err?.status === 403) {
          cachedCsrf = null;
          session = await getCsrfSession(ctx);
          json = await makeRequest(session);
        } else {
          // If first page fails, throw; otherwise break gracefully
          if (page === 0) throw err;
          break;
        }
      }

      const postings = json?.jobPostings;
      if (!Array.isArray(postings) || postings.length === 0) break;

      const pageJobs = parseDayforceJobs(postings, entry.name, board);
      let fresh = 0;
      for (const j of pageJobs) {
        if (!seen.has(j.url)) {
          seen.add(j.url);
          fresh++;
          jobs.push(j);
        }
      }

      start += postings.length;
      if (typeof json.maxCount === 'number' && jobs.length >= json.maxCount) break;
      if (fresh === 0) break;
    }

    return jobs;
  },
};
