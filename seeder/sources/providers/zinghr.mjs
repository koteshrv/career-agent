// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// ZingHR provider — the ZingNext "career website" widget that employers embed
// on their own careers page (`https://zingnext.zinghr.com/portal/embed/career-website?CareerClientKey=<key>`),
// and the older `portal.zinghr.com/Recruitment/PostToWebSite/PostToWebSiteInfo/<key>` link, which carries
// the same key. The key is a public per-employer id of the form XXXXX-XXXXX-XXXXX.
//
// What the widget itself calls (read from its page bundle):
//   GET https://mservices.zinghr.com/recruitment/api/v1/CareerConfig/GetCareerJobPostings
//       ?careerClientKey=<key>&pageIndex=<1-based>&pageSize=<n>&searchText=
// -> { code: 1, data: { careerJobPostings: [{ requisitionId, jobTitle, location, department,
//        startDate, endDate, minExp, maxExp, ... }], totalCount } }
// An empty board answers { code: 0, data: null, message: "No data found" }.
//
// The widget is a single-page app with no per-posting address, so a posting's URL is the
// widget with the requisition id in the fragment: stable, unique, and opens the board.
// The fragment carries a "/" (`#requisition/<id>`): fetcher/fingerprint.py keeps only such
// client-side-route fragments, and drops a bare `#<id>`, which made every posting one job.
//
// `zingnext.zinghr.com` / `portal.zinghr.com` URLs are auto-detected; an employer's own
// careers page needs an explicit `provider: "zinghr"` and `zinghr: { clientKey }`.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API = 'https://mservices.zinghr.com/recruitment/api/v1/CareerConfig/GetCareerJobPostings';
const WIDGET = 'https://zingnext.zinghr.com/portal/embed/career-website';
const KEY_RE = /^[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/;
const KEY_IN_URL_RE = /[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}/;
const PAGE_SIZE = 50;
const INTER_PAGE_DELAY_MS = 200;
const DEFAULT_MAX_PAGES = 100;
const MAX_PAGES_CAP = 500;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * The client key for an entry: `zinghr.clientKey`, else the key inside a zinghr.com
 * careers_url (query or path). Null when there is none.
 * @param {any} entry
 */
export function resolveClientKey(entry) {
  const explicit = entry?.zinghr?.clientKey;
  if (typeof explicit === 'string') return KEY_RE.test(explicit) ? explicit : null;
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || !/^(zingnext|portal)\.zinghr\.com$/i.test(u.hostname)) return null;
    const fromQuery = u.searchParams.get('CareerClientKey') ?? '';
    return (KEY_IN_URL_RE.exec(fromQuery) ?? KEY_IN_URL_RE.exec(u.pathname))?.[0] ?? null;
  } catch {
    return null;
  }
}

function listUrl(key, page) {
  return `${API}?careerClientKey=${key}&pageIndex=${page}&pageSize=${PAGE_SIZE}&searchText=`;
}

/**
 * Normalize one response page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} key
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseZinghrPage(json, company, key) {
  if (json == null || typeof json !== 'object' || Array.isArray(json)) {
    if (json == null) return { jobs: [], total: null, rows: 0 };
    throw new Error(`zinghr: expected { code, data }, got ${Array.isArray(json) ? 'an array' : typeof json}`);
  }
  if (json.data == null) {
    if ('code' in json) return { jobs: [], total: 0, rows: 0 }; // "No data found"
    throw new Error(`zinghr: expected { code, data }, got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = json.data.careerJobPostings;
  if (rows == null) return { jobs: [], total: typeof json.data.totalCount === 'number' ? json.data.totalCount : null, rows: 0 };
  if (!Array.isArray(rows)) throw new Error(`zinghr: expected data.careerJobPostings to be an array, got ${typeof rows}`);

  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.jobTitle === 'string' ? row.jobTitle.trim() : '';
    if (!title || row.requisitionId == null || row.requisitionId === '') continue;
    const id = safeEncodeURIComponent(row.requisitionId);
    if (id === null) continue;
    jobs.push({
      title,
      url: `${WIDGET}?CareerClientKey=${key}#requisition/${id}`,
      company,
      location: typeof row.location === 'string' ? row.location.trim() : '',
      postedAt: toEpochMs(row.startDate),
    });
  }
  return { jobs, total: typeof json.data.totalCount === 'number' ? json.data.totalCount : null, rows: rows.length };
}

/** @type {Provider} */
export default {
  id: 'zinghr',

  detect(entry) {
    const key = resolveClientKey({ careers_url: entry?.careers_url });
    return key ? { url: listUrl(key, 1) } : null;
  },

  async fetch(entry, ctx) {
    const key = resolveClientKey(entry);
    if (!key) throw new Error(`zinghr: no client key for ${entry?.name} — set zinghr.clientKey, or a zinghr.com careers_url carrying it`);

    const ctxMaxPages = Number(ctx?.maxPages);
    const pagesToFetch = Math.min(resolveMaxPages(entry), ctxMaxPages > 0 ? ctxMaxPages : Infinity);
    const jobs = [];
    const seen = new Set();
    let total = null;
    let stoppedOnError = false;

    for (let page = 1; page <= pagesToFetch; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, listUrl(key, page), { headers: { accept: 'application/json' }, redirect: 'error' });
      } catch (err) {
        if (page === 1 || ctx?.maxPages) throw err; // nothing collected, or a probe: propagate unwrapped
        console.warn(`⚠️ zinghr: ${entry.name} stopped at page ${page} (${err?.message}); keeping ${jobs.length} jobs`);
        stoppedOnError = true;
        break;
      }
      const parsed = parseZinghrPage(json, entry.name || key, key);
      total = parsed.total ?? total;
      let fresh = 0;
      for (const j of parsed.jobs) if (!seen.has(j.url)) { seen.add(j.url); jobs.push(j); fresh++; }
      // a short page, an exhausted total, or a server that ignores pageIndex (nothing new) ends the walk
      if (parsed.rows < PAGE_SIZE || fresh === 0 || (total !== null && seen.size >= total)) return jobs;
    }
    if (!stoppedOnError && !ctx?.maxPages && total !== null && jobs.length < total) {
      console.warn(`⚠️ zinghr: ${entry.name} has ${total} postings but max_pages stopped the walk at ${jobs.length} — raise max_pages on this entry`);
    }
    return jobs;
  },
};
