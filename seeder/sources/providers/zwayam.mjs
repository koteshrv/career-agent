// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Zwayam — a multi-tenant Indian ATS (Coforge, Cyient, Happiest Minds,
// Persistent Systems). No documented API; the tenant's careers page POSTs a
// small multipart/form-data body to a search endpoint (today the shared
// https://public.zwayam.com/jobs/search) and names the tenant in the body.
// Explicit-only (`provider: zwayam`, no detect() — careers sites sit on the
// tenant's own domain with no shared host pattern to match).
//
// Config on the entry:
//   api_url        search endpoint (required)
//   zwayam_domain  careers host, sent as `domain` and Origin/Referer (required)
//   company_id     base64 of the numeric company id (required)
//   zwayam_path    first path segment of the careers site, e.g. "coforge" for
//                  https://careers.coforge.com/coforge/ — job links live under
//                  it. Omit for a tenant served from the domain root
//                  (careers.persistent.com/jobview/<slug>).
//   keywords       optional array, OR-ed into the site's own keyword search

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, sleep } from './_http.mjs';
import { report } from './_slicing.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { isValidCandidate } from './_generic-extract.mjs';

const BOUNDARY = '----WebKitFormBoundary7MA4YWxkTrZu0gW';
// The page size is tenant-configured (10 on most, 9 on Persistent) and cannot
// be requested, so the walk advances by the rows each page actually returned.
const DEFAULT_MAX_PAGES = 150;
const MAX_PAGES_CAP = 2000;
const INTER_PAGE_DELAY_MS = 150;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function buildMultipartBody(fields) {
  const parts = Object.entries(fields).map(
    ([name, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
  return parts.join('') + `--${BOUNDARY}--\r\n`;
}

function toEpochMs(value) {
  const n = Number(value);
  return value != null && Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Normalize one search page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} jobBase  e.g. "https://careers.example.com/acme/jobview/"
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number, hasMore: boolean }}
 */
export function parseZwayamResponse(json, company, jobBase) {
  if (json == null) return { jobs: [], total: null, rows: 0, hasMore: false };
  const data = json?.data;
  if (!data || typeof data !== 'object' || (data.data != null && !Array.isArray(data.data))) {
    throw new Error(`zwayam: expected data.data[], got keys [${Object.keys(data ?? json).join(', ')}]`);
  }
  const hits = data.data ?? [];
  const jobs = [];
  for (const hit of hits) {
    const src = hit?._source;
    const title = typeof src?.jobTitle === 'string' ? src.jobTitle.trim() : '';
    if (!title || !src.jobUrl) continue;
    const seg = safeEncodeURIComponent(src.jobUrl);
    if (seg === null) continue;
    const url = jobBase + seg;
    if (!isValidCandidate(url, title, true)) continue;
    const location = String(src.location || src.locationSeparatedbySlash || '')
      .split(';').map(s => s.trim()).filter(Boolean).join(' | ');
    /** @type {import('./_types.js').Job} */
    const job = { title, url, company, location, postedAt: toEpochMs(src.createdDate) };
    const description = htmlToText(src.mediumDescription || src.mediumDescriptionWithoutHtml || '');
    if (description) job.description = description;
    jobs.push(job);
  }
  return {
    jobs,
    total: typeof data.totalCount === 'number' ? data.totalCount : null,
    rows: hits.length,
    hasMore: data.hasMoreData === true,
  };
}

/** @type {Provider} */
export default {
  id: 'zwayam',

  async fetch(entry, ctx) {
    const apiUrl = entry.api_url;
    const domain = entry.zwayam_domain;
    const companyId = entry.company_id;
    if (!apiUrl || !domain || !companyId) {
      throw new Error('zwayam: entry.api_url, entry.zwayam_domain, and entry.company_id are all required');
    }
    const tenantPath = String(entry.zwayam_path || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    const jobBase = `https://${domain}/${tenantPath ? `${tenantPath}/` : ''}jobview/`;
    const company = entry.name || domain;
    const keywords = Array.isArray(entry.keywords) ? entry.keywords : [];
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const headers = {
      Origin: `https://${domain}`,
      Referer: `https://${domain}/`,
      'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`,
      // The Zwayam edge never answers the repo's default crawler User-Agent.
      'User-Agent': BROWSER_LIKE_USER_AGENT,
    };

    const jobs = [];
    const seen = new Set();
    let offset = 0;
    let truncated = false;
    let total = null;
    let rejected = 0; // rows the parser drops as non-jobs (title "NA", no slug): not a shortfall

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      const filterCri = {
        paginationStartNo: offset, // a row offset, not a page number
        selectedCall: 'sort',
        sortCriteria: { name: 'modifiedDate', isAscending: false },
        ...(keywords.length ? { anyOfTheseWords: keywords.join(' OR ') } : {}),
      };
      const body = buildMultipartBody({ filterCri: JSON.stringify(filterCri), domain, companyId });

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, apiUrl, { method: 'POST', headers, body, redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ zwayam: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return report(jobs, { total, truncated: true });
      }

      const parsed = parseZwayamResponse(json, company, jobBase);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      total = parsed.total ?? total;
      rejected += parsed.rows - parsed.jobs.length;
      offset += parsed.rows;
      if (parsed.rows === 0 || !parsed.hasMore || (parsed.total !== null && offset >= parsed.total)) break;
      if (page === maxPages - 1 && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ zwayam: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return report(jobs, { total: total === null ? null : Math.max(0, total - rejected), truncated });
  },
};
