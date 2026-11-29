// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Paylocity Recruiting provider (→ tracked_companies) — the public job board
// every Paylocity customer gets at
// `https://recruiting.paylocity.com/recruiting/jobs/All/<guid>/<Company>`
// (some tenants sit on a sharded host like `2000recruiting.paylocity.com`).
// The page is server-rendered with the whole board inlined as one
// `window.pageData = {...};` JSON line (`Jobs: [...]` — 78 jobs seen live on
// one board), so a single GET of `careers_url` is the entire fetch.
// Job detail URL: `https://<host>/Recruiting/Jobs/Details/<JobId>`.

import { fetchTextWithRetry } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const HOST_RE = /^[a-z0-9]*recruiting\.paylocity\.com$/;
const BOARD_PATH_RE = /^\/recruiting\/jobs\/all\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/|$)/i;
const PAGE_DATA_RE = /window\.pageData\s*=\s*(\{.*\});?\s*$/m;

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** The validated board URL from careers_url, or null. Only *recruiting.paylocity.com is ever requested. */
export function resolveBoardUrl(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    if (!HOST_RE.test(u.hostname.toLowerCase())) return null;
    if (!BOARD_PATH_RE.test(u.pathname)) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** The `window.pageData` JSON object from the board HTML, or null. Exported for tests. */
export function parsePageData(html) {
  const m = typeof html === 'string' ? PAGE_DATA_RE.exec(html) : null;
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function formatLocation(row) {
  const loc = row.JobLocation;
  if (loc && typeof loc === 'object') {
    const parts = [loc.City, loc.State, loc.Country].map((p) => String(p || '').trim()).filter(Boolean);
    if (parts.length) return parts.join(', ');
  }
  return typeof row.LocationName === 'string' && row.ShouldDisplayLocation !== false ? row.LocationName.trim() : '';
}

/**
 * Normalize pageData. Exported for tests.
 * @param {any} pageData
 * @param {string} company
 * @param {string} origin e.g. https://recruiting.paylocity.com
 * @returns {import('./_types.js').Job[]}
 */
export function parsePaylocityJobs(pageData, company, origin) {
  if (pageData == null || pageData.Jobs == null) return [];
  if (!Array.isArray(pageData.Jobs)) throw new Error(`paylocity: expected Jobs[], got ${typeof pageData.Jobs} (pageData keys [${Object.keys(pageData).join(', ')}])`);
  const jobs = [];
  const seen = new Set();
  for (const row of pageData.Jobs) {
    const title = typeof row?.JobTitle === 'string' ? row.JobTitle.trim() : '';
    if (!title || row.JobId == null || row.JobId === '' || seen.has(row.JobId)) continue;
    const id = safeEncodeURIComponent(row.JobId);
    if (id === null) continue;
    seen.add(row.JobId);
    const job = {
      title,
      url: `${origin}/Recruiting/Jobs/Details/${id}`,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.PublishedDate),
    };
    // The board inlines only a ~110-char teaser of the JD — still free text
    // for the content filter, so keep it.
    const description = htmlToText(row.Description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'paylocity',

  detect(entry) {
    const url = resolveBoardUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry, ctx) {
    const boardUrl = resolveBoardUrl(entry);
    if (!boardUrl) throw new Error(`paylocity: cannot derive the board for ${entry.name} — careers_url must be https://recruiting.paylocity.com/recruiting/jobs/All/<guid>/...`);
    const html = await fetchTextWithRetry(ctx, boardUrl, {
      headers: { accept: 'text/html' },
      redirect: 'error',
      timeoutMs: 30_000, // the whole board ships in one HTML response
    });
    const pageData = parsePageData(html);
    if (!pageData) throw new Error(`paylocity: no window.pageData found on ${boardUrl} — the page layout may have changed`);
    return parsePaylocityJobs(pageData, entry.name, new URL(boardUrl).origin);
  },
};
