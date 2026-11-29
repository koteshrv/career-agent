// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Publicis Sapient provider — the job-search servlet behind
// careers.publicissapient.com/job-search (plain GET, Solr-style start/rows,
// no auth). Single company on a fixed host, so there is no URL to detect:
// reachable only by an explicit `provider: publicis-sapient`.
//
// Optional `publicis: { country: "India" }` applies the site's own country
// filter server-side; without it the whole board (~400 roles) is returned.
//
// The list payload carries no description; that is left for the JD fetcher.

import { fetchJsonWithRetry, sleep } from './_http.mjs';

const SITE = 'https://careers.publicissapient.com';
const API_URL = `${SITE}/bin/ps-redesign/careersJobsearch`;
const PAGE_SIZE = 400; // the site asks for 20; 400 is accepted (403 jobs = 2 requests, Oct 2026)
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 200;
// jobDetailUrl is host-controlled and already a slug path: accept only that
// shape rather than re-encoding it (which would double-encode real slugs).
const DETAIL_PATH_RE = /^\/job-details\/[A-Za-z0-9._~%-]+$/;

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

function buildUrl(start, country) {
  const params = new URLSearchParams({
    searchType: '/search',
    lang: 'en',
    facetFields: 'countryName,city,teams,experienceLevel,remote,typeOfEmployment',
    q: '',
    start: String(start),
    rows: String(PAGE_SIZE),
  });
  if (country) params.set('country', country);
  return `${API_URL}?${params}`;
}

/**
 * Normalize one search page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parsePublicisSapientResponse(json, company) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  const response = json?.response;
  if (!response || typeof response !== 'object') {
    throw new Error(`publicis-sapient: expected response.docs, got keys [${Object.keys(json).join(', ')}]`);
  }
  const docs = Array.isArray(response.docs) ? response.docs : [];
  const jobs = [];
  for (const doc of docs) {
    const title = typeof doc?.name === 'string' ? doc.name.trim() : '';
    const path = doc?.jobDetailUrl;
    if (!title || typeof path !== 'string' || !DETAIL_PATH_RE.test(path)) continue;
    jobs.push({
      title,
      url: SITE + path,
      company,
      location: (typeof doc.displayLocation === 'string' && doc.displayLocation.trim())
        || [doc.city, doc.countryName].filter(v => typeof v === 'string' && v).join(', '),
      postedAt: toEpochMs(doc.releasedDate),
    });
  }
  return { jobs, total: typeof response.numFound === 'number' ? response.numFound : null, rows: docs.length };
}

/** @type {Provider} */
export default {
  id: 'publicis-sapient',

  detect(entry) {
    return entry?.provider === 'publicis-sapient' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Publicis Sapient';
    const country = typeof entry.publicis?.country === 'string' ? entry.publicis.country.trim() : '';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, buildUrl(page * PAGE_SIZE, country), {
          headers: { accept: 'application/json' },
          redirect: 'error',
          timeoutMs: 30_000,
        });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ publicis-sapient: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parsePublicisSapientResponse(json, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      const fetched = (page + 1) * PAGE_SIZE;
      if (parsed.rows < PAGE_SIZE || (parsed.total !== null && fetched >= parsed.total)) break;
      if (page === maxPages - 1 && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ publicis-sapient: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
