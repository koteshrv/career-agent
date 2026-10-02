// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Housing.com (REA India) provider — careers.housing.com, a WordPress site
// running WP Job Manager. Single company on a fixed host, so it is reachable
// only by an explicit `provider: housing`.
//
// Two list requests, joined on the WordPress post id: the REST route
// /wp-json/wp/v2/job-listings carries title, link, date and the full
// description but no location; the public listing's HTML
// (POST /jm-ajax/get_listings/) carries the city. Only jobs the public
// listing shows are returned. No per-job requests.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';

const ORIGIN = 'https://careers.housing.com';
const REST_URL = `${ORIGIN}/wp-json/wp/v2/job-listings`;
const LISTING_URL = `${ORIGIN}/jm-ajax/get_listings/`;
const PAGE_SIZE = 100;
const MAX_PAGES = 10; // own ceiling, never taken from the source's reported totals
const INTER_PAGE_DELAY_MS = 200;

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(`${String(value).replace(/Z$/, '')}Z`); // date_gmt carries no zone suffix
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Map post id → city from the listing HTML (first item of each row's
 * `custom-meta` list). Exported for tests.
 * @param {string} html
 * @returns {Map<string, string>}
 */
export function parseListingLocations(html) {
  const out = new Map();
  if (typeof html !== 'string') return out;
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const starts = [...clean.matchAll(/<li\b[^>]*\bclass="([^"]*\bjob_listing\b[^"]*)"/g)];
  starts.forEach((m, i) => {
    const id = /\bpost-(\d+)\b/.exec(m[1])?.[1];
    if (!id || out.has(id)) return;
    const chunk = clean.slice(m.index, starts[i + 1]?.index);
    const city = /<ul class="custom-meta">\s*<li>([^<]*)<\/li>/.exec(chunk)?.[1];
    out.set(id, city ? decodeEntities(city).replace(/\s+/g, ' ').trim() : '');
  });
  return out;
}

/**
 * Join REST rows with the listing's locations. Exported for tests.
 * @param {any} rest  parsed REST array
 * @param {Map<string, string>} locations
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseHousingJobs(rest, locations, company) {
  if (rest == null) return [];
  if (!Array.isArray(rest)) {
    throw new Error(`housing: expected a job-listings array, got keys [${Object.keys(rest).join(', ')}]`);
  }
  const jobs = [];
  const seen = new Set();
  for (const row of rest) {
    const id = String(row?.id ?? '');
    const title = typeof row?.title?.rendered === 'string' ? htmlToText(row.title.rendered) : '';
    const link = typeof row?.link === 'string' ? row.link : '';
    if (!id || !title || seen.has(id) || !locations.has(id)) continue;
    let url;
    try {
      const u = new URL(link);
      if (u.origin !== ORIGIN) continue;
      url = u.href;
    } catch { continue; }
    seen.add(id);
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company,
      location: locations.get(id) || '',
      postedAt: toEpochMs(row.date_gmt) ?? toEpochMs(row.date),
    };
    const description = htmlToText(row?.content?.rendered);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'housing',

  detect(entry) {
    return entry?.provider === 'housing' ? { url: REST_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Housing.com (REA India)';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(MAX_PAGES, probing ? Number(ctx.maxPages) : Infinity);

    const rest = [];
    const locations = new Map();
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `${REST_URL}?per_page=${PAGE_SIZE}&page=${page}`, {
          headers: { accept: 'application/json' },
          redirect: 'error',
        });
      } catch (err) {
        // WordPress answers 400 for a page past the end; a first-page failure is real.
        if (page === 1 || probing || err?.status !== 400) throw err;
        break;
      }
      if (!Array.isArray(json)) { parseHousingJobs(json, locations, company); break; } // throws on a wrong shape
      rest.push(...json);

      const listing = await fetchJsonWithRetry(ctx, LISTING_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: ORIGIN, referer: `${ORIGIN}/join-us/` },
        body: `search_keywords=&search_location=&per_page=${PAGE_SIZE}&page=${page}&show_pagination=false`,
        redirect: 'error',
      });
      for (const [id, city] of parseListingLocations(listing?.html)) locations.set(id, city);

      if (json.length < PAGE_SIZE) break;
      if (page === maxPages && !probing) console.warn(`⚠️ housing: stopped at ${maxPages} pages — board may be larger`);
    }

    if (rest.length && !locations.size) {
      throw new Error('housing: job-listings returned rows but the listing HTML had none (markup changed?)');
    }
    return parseHousingJobs(rest, locations, company);
  },
};
