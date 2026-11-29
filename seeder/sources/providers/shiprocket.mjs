// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Shiprocket provider — the WordPress REST collection behind
// careers.shiprocket.in (`GET /wp-json/wp/v2/jobs?per_page=100`, no auth).
// Single company on a fixed host: reachable only by an explicit
// `provider: shiprocket`. The only entry key is the optional `max_pages`.
//
// The REST payload has no location (the site shows it only in its rendered
// listing), so `location` is left empty. The content is HTML and comes with
// the list, so it is passed through as the description.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { htmlToText } from './_html-to-text.mjs';

const ORIGIN = 'https://careers.shiprocket.in';
const API_URL = `${ORIGIN}/wp-json/wp/v2/jobs`;
const PAGE_SIZE = 100; // WordPress REST maximum
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 200;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

// `date_gmt` has no zone suffix; it is UTC.
function toEpochMs(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const parsed = Date.parse(`${value}Z`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Normalize one REST page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseShiprocketPage(json, company) {
  if (json == null) return [];
  if (!Array.isArray(json)) {
    throw new Error(`shiprocket: expected a JSON array, got ${typeof json}`);
  }
  const jobs = [];
  for (const row of json) {
    const title = decodeEntities(String(row?.title?.rendered ?? '')).replace(/\s+/g, ' ').trim();
    let url;
    try { url = new URL(row?.link); } catch { continue; }
    if (!title || url.origin !== ORIGIN) continue;
    const job = { title, url: url.origin + url.pathname, company, location: '', postedAt: toEpochMs(row.date_gmt) };
    const description = typeof row?.content?.rendered === 'string' ? htmlToText(row.content.rendered) : '';
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'shiprocket',

  detect(entry) {
    return entry?.provider === 'shiprocket' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Shiprocket';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `${API_URL}?per_page=${PAGE_SIZE}&page=${page}`, { headers: { accept: 'application/json' }, redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        // Past the last page WordPress answers HTTP 400 — that is the end, not a failure.
        if (page > 1 && err?.status === 400) return jobs;
        if (probing || page === 1) throw err;
        console.warn(`⚠️ shiprocket: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const rows = Array.isArray(json) ? json.length : 0;
      for (const job of parseShiprocketPage(json, company)) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (rows < PAGE_SIZE) break;
      if (page === maxPages && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ shiprocket: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
