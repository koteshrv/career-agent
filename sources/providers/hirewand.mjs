// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HireWand provider — the public listing call behind careers.sasken.com/tb/
// saskenjobs/ (a white-label shell that embeds hirewand.com's listing for
// account 2022). `GET /public/listingdata` needs no credentials, so none are
// sent: no Authorization header, no application key. Offset-paged.
//
// Single company on a fixed host and account: the account id is not in the
// careers URL (the shell is a client-rendered page), so this is reachable only
// by an explicit `provider: hirewand`, no entry keys.
//
// The response is heavy (~800 KB per 50 jobs) because it also carries account
// blocks (`accountInfo`, `accountPreference`); only `jobs.requirements` is
// read. Location is present on only about half the rows; those without one get
// ''. Each row's own `jobURL` is the job URL.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';

const ORIGIN = 'https://www.hirewand.com';
const ACCOUNT_ID = '2022'; // Sasken Technologies
const PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 300;
const PAGE_TIMEOUT_MS = 60_000;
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

// jobdetails.location_arr.value[] when present, else needjson.location[].uniqueuiref.
function formatLocation(row) {
  const fromDetails = row?.jobdetails?.location_arr?.value;
  const names = Array.isArray(fromDetails) && fromDetails.length
    ? fromDetails
    : (Array.isArray(row?.needjson?.location) ? row.needjson.location.map(l => l?.uniqueuiref) : []);
  return [...new Set(names.map(s => (typeof s === 'string' ? s.trim() : '')).filter(Boolean))].join(' | ');
}

/**
 * Normalize one listing page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseHirewandResponse(json, company) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  const list = json?.jobs;
  if (!list || typeof list !== 'object') {
    throw new Error(`hirewand: expected jobs.requirements, got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = Array.isArray(list.requirements) ? list.requirements : [];
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    let url = '';
    try {
      const u = new URL(row?.jobURL);
      if (u.protocol === 'https:' && u.hostname === 'www.hirewand.com' && !u.port) url = u.href;
    } catch { /* no usable URL */ }
    if (!title || !url) continue;
    const job = { title, url, company, location: formatLocation(row), postedAt: toEpochMs(row.created_at) };
    const description = htmlToText(row.jdText);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof list.matchCount === 'number' ? list.matchCount : null, rows: rows.length };
}

/** @type {Provider} */
export default {
  id: 'hirewand',

  detect(entry) {
    return entry?.provider === 'hirewand' ? { url: `${ORIGIN}/public/listingdata?accountid=${ACCOUNT_ID}` } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Sasken Technologies';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const started = Date.now();
    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) {
        if (Date.now() - started > TIME_BUDGET_MS) {
          console.warn(`⚠️ hirewand: stopped at page ${page + 1} to stay inside the caller's timeout (keeping ${jobs.length} jobs)`);
          return jobs;
        }
        await sleep(INTER_PAGE_DELAY_MS, ctx);
      }

      let parsed;
      try {
        const json = await fetchJsonWithRetry(ctx, `${ORIGIN}/public/listingdata?accountid=${ACCOUNT_ID}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`, {
          headers: { accept: 'application/json' }, // deliberately no Authorization / key headers
          redirect: 'error',
          timeoutMs: PAGE_TIMEOUT_MS,
        });
        parsed = parseHirewandResponse(json, company);
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ hirewand: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (parsed.rows < PAGE_SIZE || (parsed.total !== null && (page + 1) * PAGE_SIZE >= parsed.total)) break;
      if (page === maxPages - 1 && !probing) truncated = true;
    }
    if (truncated) console.warn(`⚠️ hirewand: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
