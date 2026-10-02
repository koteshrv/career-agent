// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Infogain provider — the in-house careers portal at career.tenarai.com
// (Infogain's rebrand site). Single company on a fixed host, so there is no
// URL to detect: reachable only by an explicit `provider: infogain`, no entry
// keys.
//
// The job API wants an anonymous bearer token that the public page itself
// obtains with a two-step bootstrap: POST /auth/bootstrap -> { apiCode }, then
// POST /auth/token with header `x-api-code` -> { token }. No credentials are
// involved; the token is requested once per run. The list is then pulled with
// POST /Jobs/get-job-list, 48 per page, until data.pagination.totalPages.
//
// The list carries the posting summary as plain text, so `description` is
// filled from `JobSummary`. No per-job requests.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const ORIGIN = 'https://career.tenarai.com';
const API = `${ORIGIN}/api/api`;
const JOB_URL = `${ORIGIN}/job/`;
const PAGE_SIZE = 48;
const MAX_PAGES = 60; // own ceiling (~2900 jobs); the board has ~8 pages today
const INTER_PAGE_DELAY_MS = 200;

const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json', origin: ORIGIN };

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** "Pune,Noida" + "India" -> "Pune, Noida, India"; a missing half is just dropped. */
function formatLocation(row) {
  const cities = str(row?.displaySubLocation).split(',').map(s => s.trim()).filter(Boolean);
  return [...cities, str(row?.displayLocation)].filter(Boolean).join(', ');
}

/**
 * Normalize one get-job-list response. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], totalPages: number | null, rows: number }}
 */
export function parseInfogainResponse(json, company) {
  if (json == null) return { jobs: [], totalPages: null, rows: 0 };
  const data = json?.data;
  if (!data || typeof data !== 'object') {
    throw new Error(`infogain: expected data.jobs, got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = Array.isArray(data.jobs) ? data.jobs : [];
  const jobs = [];
  for (const row of rows) {
    const title = str(row?.Role);
    if (!title || row?.JobId == null || row.JobId === '') continue;
    const seg = safeEncodeURIComponent(row.JobId);
    if (seg === null) continue;
    const description = htmlToText(str(row.JobSummary));
    jobs.push({
      title,
      url: JOB_URL + seg,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.PostedON),
      ...(description ? { description } : {}),
    });
  }
  const tp = Number(data.pagination?.totalPages);
  return { jobs, totalPages: Number.isInteger(tp) && tp >= 0 ? tp : null, rows: rows.length };
}

async function anonymousToken(ctx) {
  const opts = (extra = {}) => ({ method: 'POST', headers: { ...JSON_HEADERS, ...extra }, body: '{}', redirect: 'error' });
  const boot = await fetchJsonWithRetry(ctx, `${API}/auth/bootstrap`, opts());
  if (typeof boot?.apiCode !== 'string' || !boot.apiCode) throw new Error('infogain: bootstrap returned no apiCode');
  const tok = await fetchJsonWithRetry(ctx, `${API}/auth/token`, opts({ 'x-api-code': boot.apiCode }));
  if (typeof tok?.token !== 'string' || !tok.token) throw new Error('infogain: token step returned no token');
  return tok.token;
}

/** @type {Provider} */
export default {
  id: 'infogain',

  detect(entry) {
    return entry?.provider === 'infogain' ? { url: `${ORIGIN}/opportunities` } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Infogain';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(MAX_PAGES, probing ? Number(ctx.maxPages) : Infinity);
    const token = await anonymousToken(ctx);

    const jobs = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, `${API}/Jobs/get-job-list`, {
          method: 'POST',
          headers: { ...JSON_HEADERS, authorization: `Bearer ${token}` },
          body: JSON.stringify({
            pageNumber: page, pageSize: PAGE_SIZE, sortBy: 1, postedWithinDays: 0,
            locationIds: '', workTypeIds: '', searchText: '', skillIds: '', experienceRangeIds: '',
          }),
          redirect: 'error',
        });
      } catch (err) {
        if (probing || page === 1) throw err;
        console.warn(`⚠️ infogain: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      const parsed = parseInfogainResponse(json, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (parsed.rows === 0 || (parsed.totalPages !== null && page >= parsed.totalPages)) break;
      if (page === maxPages && !probing) console.warn(`⚠️ infogain: stopped at ${maxPages} pages`);
    }
    return jobs;
  },
};
