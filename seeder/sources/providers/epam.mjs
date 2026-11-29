// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// EPAM provider — the public search API behind careers.epam.com (GET,
// offset-paginated, no auth). Single company on a fixed host, so there is no
// URL to detect: reachable only by an explicit `provider: epam`.
//
// Optional `epam: { country: "India" }` applies the site's own country facet
// server-side (the name is resolved to the facet id with one extra request);
// without it the whole board (~5,000 roles, ~100 requests) is returned.
//
// The list payload carries the whole JD (intro `description` + `category`
// duty/requirement lists, see detail/epam.mjs), so `description` is filled for
// free. `contact_email` and the other recruiter-side fields in the payload are
// deliberately not read.

import { report } from './_slicing.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { epamToText } from '../detail/epam.mjs';

const SITE = 'https://careers.epam.com';
const API_URL = `${SITE}/api/jobs/v2/search/careers-i18n`;
const PAGE_SIZE = 50; // server cap: size=100 still returns 50 (the site asks for 10)
const DEFAULT_MAX_PAGES = 200; // 5,064 roles = 102 pages observed 2026-10
const MAX_PAGES_CAP = 400;
const INTER_PAGE_DELAY_MS = 200;
const REQUEST_TIMEOUT_MS = 20_000; // ~1 MB of JSON per page
// The caller kills the bridge at 300 s and gets nothing; stop early and keep
// what was collected instead.
const TIME_BUDGET_MS = 240_000;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function searchUrl(from, size, countryId) {
  // sortBy must be the site's own value: an unknown field (e.g. `date`) is an HTTP 500.
  const qs = `from=${from}&lang=en&size=${size}&sortBy=relevance%3Brelocation%3Dasc&websiteLocale=en-us`;
  return `${API_URL}?${qs}${countryId ? `&facets=country%3D${encodeURIComponent(countryId)}` : ''}`;
}

function formatLocation(item) {
  const names = list => (Array.isArray(list) ? list : []);
  let parts = names(item.city).map(c => [c?.name, c?.country?.name].filter(Boolean).join(', ')).filter(Boolean);
  // Remote roles carry no city, only the countries they are open to.
  if (!parts.length) parts = names(item.country).map(c => c?.name).filter(Boolean);
  const loc = [...new Set(parts)].join(' | ');
  return item.vacancy_type === 'Remote' ? (loc ? `${loc} (Remote)` : 'Remote') : loc;
}

function envelope(json) {
  if (json == null || (typeof json === 'object' && !Object.keys(json).length)) return null;
  const data = json.data;
  if (!data || typeof data !== 'object') {
    throw new Error(`epam: expected data.jobs, got keys [${Object.keys(json).join(', ')}]`);
  }
  return data;
}

/**
 * Normalize one search page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseEpamResponse(json, company) {
  const data = envelope(json);
  if (!data) return { jobs: [], total: null, rows: 0 };
  const items = Array.isArray(data.jobs) ? data.jobs : [];
  const jobs = [];
  for (const item of items) {
    const title = typeof item?.name === 'string' ? item.name.trim() : '';
    const path = item?.seo?.url;
    if (!title || typeof path !== 'string' || !/^\/[^/\\]/.test(path)) continue;
    if (item.is_hidden === true || item.is_expired === true) continue;
    if (safeEncodeURIComponent(path) === null) continue; // lone surrogate: drop, don't degrade
    const job = {
      title,
      url: SITE + path,
      company,
      location: formatLocation(item),
      postedAt: toEpochMs(item.created_at),
    };
    const description = epamToText(item);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof data.total === 'number' ? data.total : null, rows: items.length };
}

/** @type {Provider} */
export default {
  id: 'epam',

  detect(entry) {
    return entry?.provider === 'epam' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'EPAM';
    const country = typeof entry.epam?.country === 'string' ? entry.epam.country.trim() : '';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const opts = { headers: { accept: 'application/json' }, redirect: 'error', timeoutMs: REQUEST_TIMEOUT_MS };
    const started = Date.now();

    let countryId = '';
    if (country) {
      // The facet filters by id; the facet list of any response maps name → id.
      const facets = envelope(await fetchJsonWithRetry(ctx, searchUrl(0, 1), opts))?.facets?.country;
      const hit = (Array.isArray(facets) ? facets : []).find(f => String(f?.key).toLowerCase() === country.toLowerCase());
      if (!hit?.id) throw new Error(`epam: country "${country}" is not one of the site's country facets`);
      countryId = String(hit.id);
    }

    const jobs = [];
    const seen = new Set();
    let from = 0;
    let truncated = false;
    let total = null;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, searchUrl(from, PAGE_SIZE, countryId), opts);
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ epam: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return report(jobs, { total, truncated: true });
      }

      const parsed = parseEpamResponse(json, company);
      if (parsed.total !== null) total = parsed.total;
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      // Advance by what the server actually returned, so a lower server-side
      // page cap cannot end the walk early.
      from += parsed.rows;
      if (parsed.rows === 0 || (parsed.total !== null && from >= parsed.total)) break;
      if (Date.now() - started > TIME_BUDGET_MS) {
        console.warn(`⚠️ epam: time budget reached after ${page + 1} pages (keeping ${jobs.length} jobs) — set epam.country to narrow the pull`);
        return report(jobs, { total, truncated: true });
      }
      if (page === maxPages - 1 && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ epam: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return report(jobs, { total, truncated });
  },
};
