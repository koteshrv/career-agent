// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// UST provider — the Coveo search index behind https://www.ust.com/en/jobsearch.
// Two steps, both what the page itself does for a logged-out visitor:
//   1. GET  www.ust.com/services/search  -> { token } (anonymous search token)
//   2. POST <org>.org.coveo.com/rest/search/v2 with that bearer token
// Single company on fixed hosts, so there is no URL to detect: reachable only
// by an explicit `provider: ust`. No entry keys beyond `max_pages`.
//
// Job URL: the result's `clickUri` (www.ust.com/jobs/<n>) is a 404; the page
// opens a posting from the `#jobid=<id>` hash. The id is repeated as a query
// parameter because both URL keys in this repo (url-key.mjs, jd_fetcher
// canonicalize_url) drop the fragment — hash alone would key every UST job
// to the same URL.
//
// www.ust.com sits behind Cloudflare and answers the default User-Agent with
// 403, hence BROWSER_LIKE_USER_AGENT on the token request.

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { htmlToText } from './_html-to-text.mjs';

const TOKEN_URL = 'https://www.ust.com/services/search';
const SEARCH_URL = 'https://ustglobalproduction4ggrtx7v.org.coveo.com/rest/search/v2?organizationId=ustglobalproduction4ggrtx7v';
const JOB_URL = 'https://www.ust.com/en/jobsearch';
const PAGE_SIZE = 200; // the site asks for 10; up to 1000 is accepted (~7 KB a row with the JD)
// Coveo serves at most the first 5,000 results of a query by default, so 25
// pages is both the default and the ceiling.
const DEFAULT_MAX_PAGES = 25;
const MAX_PAGES_CAP = 25;
const INTER_PAGE_DELAY_MS = 200;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatLocation(raw) {
  const country = typeof raw?.country === 'string' ? raw.country.trim() : '';
  const cities = (Array.isArray(raw?.city) ? raw.city : [raw?.city]).filter(c => typeof c === 'string' && c.trim());
  if (!cities.length) return country;
  return cities.map(c => [c.trim(), country].filter(Boolean).join(', ')).join(' | ');
}

// No sortCriteria: '@date_posted descending' makes this index answer totalCount 0.
function buildBody(page) {
  return JSON.stringify({
    searchHub: 'prod-jobs-search-hub',
    numberOfResults: PAGE_SIZE,
    firstResult: page * PAGE_SIZE,
    fieldsToInclude: ['jobid', 'jobtitle', 'city', 'country', 'date_posted', 'data'],
  });
}

/**
 * Normalize one Coveo page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseUstResponse(json, company) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  if (!Array.isArray(json.results)) {
    if (json.results == null && Object.keys(json).length === 0) return { jobs: [], total: null, rows: 0 };
    throw new Error(`ust: expected results[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const jobs = [];
  for (const result of json.results) {
    const raw = result?.raw;
    const title = [result?.title, raw?.jobtitle].find(t => typeof t === 'string' && t.trim())?.trim();
    if (!title || raw?.jobid == null || raw.jobid === '') continue;
    const seg = safeEncodeURIComponent(raw.jobid);
    if (seg === null) continue;
    const job = {
      title,
      url: `${JOB_URL}?jobid=${seg}#jobid=${seg}`,
      company,
      location: formatLocation(raw),
      postedAt: toEpochMs(raw.date_posted),
    };
    const description = htmlToText(raw.data);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof json.totalCount === 'number' ? json.totalCount : null, rows: json.results.length };
}

/** @type {Provider} */
export default {
  id: 'ust',

  detect(entry) {
    return entry?.provider === 'ust' ? { url: JOB_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'UST';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const auth = await fetchJsonWithRetry(ctx, `${TOKEN_URL}?currentDate=${Date.now()}`, {
      headers: { accept: 'application/json', 'User-Agent': BROWSER_LIKE_USER_AGENT },
      redirect: 'error',
    });
    const token = auth?.token;
    if (typeof token !== 'string' || !token) throw new Error('ust: /services/search returned no search token');

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, SEARCH_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
          body: buildBody(page),
          redirect: 'error',
          timeoutMs: 30_000, // a 200-row page with JDs is ~1.4 MB
        });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ ust: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseUstResponse(json, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      const fetched = (page + 1) * PAGE_SIZE;
      if (parsed.rows < PAGE_SIZE || (parsed.total !== null && fetched >= parsed.total)) break;
      if (page === maxPages - 1 && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ ust: stopped at ${maxPages} pages — raise max_pages on this entry for the full board (ceiling ${MAX_PAGES_CAP})`);
    return jobs;
  },
};
