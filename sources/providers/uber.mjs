// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Uber provider — the public JSON search API behind jobs.uber.com
// (GET, paginated, no auth). Single company on a fixed host, so there is no
// URL to detect: reachable only by an explicit `provider: uber`.
//
// No entry keys beyond `name` and the optional `max_pages`. The page size is
// fixed at 10 by the server (`pageSize=` is ignored), so the whole board
// (~580 roles) is ~59 requests. The list payload carries the full description.
//
// The host's WAF answers 403 to a non-browser User-Agent, hence
// BROWSER_LIKE_USER_AGENT.

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://jobs.uber.com/api/jobs/search/';
const JOB_URL = 'https://jobs.uber.com/en/jobs/';
const DEFAULT_MAX_PAGES = 150; // 59 pages observed (2026-10); headroom for growth
const MAX_PAGES_CAP = 500;
const INTER_PAGE_DELAY_MS = 200;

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

function formatLocation(locations) {
  if (!Array.isArray(locations)) return '';
  const parts = locations
    .map(l => (typeof l?.Address === 'string' && l.Address.trim()) || [l?.City, l?.Region, l?.Country].filter(Boolean).join(', '))
    .filter(Boolean);
  return [...new Set(parts)].join(' | ');
}

/**
 * Normalize one search page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], totalPages: number | null, rows: number }}
 */
export function parseUberResponse(json, company) {
  if (json == null) return { jobs: [], totalPages: null, rows: 0 };
  if (typeof json !== 'object' || !('jobs' in json)) {
    throw new Error(`uber: expected a "jobs" list, got keys [${Object.keys(Object(json)).join(', ')}]`);
  }
  const items = Array.isArray(json.jobs) ? json.jobs : [];
  const jobs = [];
  for (const item of items) {
    const title = typeof item?.Title === 'string' ? item.Title.trim() : '';
    if (!title || item?.Id == null || item.Id === '') continue;
    const seg = safeEncodeURIComponent(item.Id);
    if (seg === null) continue;
    // Description is a whole HTML document whose <head> holds a junk <title>.
    const description = htmlToText(typeof item.Description === 'string' ? item.Description.replace(/<head\b[\s\S]*?<\/head\s*>/i, ' ') : '');
    jobs.push({
      title,
      url: `${JOB_URL}${seg}/`,
      company,
      location: formatLocation(item.Locations),
      postedAt: toEpochMs(item.DisplayDate),
      ...(description ? { description } : {}),
    });
  }
  return { jobs, totalPages: typeof json.totalPages === 'number' ? json.totalPages : null, rows: items.length };
}

/** @type {Provider} */
export default {
  id: 'uber',

  detect(entry) {
    return entry?.provider === 'uber' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Uber';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `${API_URL}?page=${page}`, {
          headers: { accept: 'application/json', 'User-Agent': BROWSER_LIKE_USER_AGENT },
          redirect: 'error',
        });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ uber: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseUberResponse(json, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (parsed.rows === 0 || (parsed.totalPages !== null && page >= parsed.totalPages)) break;
      if (page === maxPages && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ uber: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
