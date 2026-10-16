// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// WorkLlama provider — the anonymous candidate-portal API every WorkLlama ATS
// tenant exposes: `POST https://<tenant>.workllama.com/wl-jobs-svc/api/v2/jobpostings/<code>`
// (page-numbered, no auth). One module for all tenants. Entry keys:
//   careers_url        any URL on `https://<tenant>.workllama.com` (host allowlist,
//                      checked before any request)
//   workllama.code     the tenant's company code, e.g. INNSOL
//   workllama.job_base optional https origin used to build posting links
//                      (default `https://<tenant>.workllama.com/atsuser/jobdetails`
//                      for the raw host; a branded careers site serving
//                      `<origin>/job/<id>` is nicer for users)
//   max_pages          optional page ceiling
//
// The list payload carries the description (HTML), so it is passed through.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PAGE_SIZE = 50; // the portal UI asks for 10; 50 is accepted
const DEFAULT_MAX_PAGES = 40;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,40}$/;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** `https://<tenant>.workllama.com` from careers_url, or null. Only that host shape is ever requested. */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = /^([a-z0-9-]+)\.workllama\.com$/.exec(u.hostname.toLowerCase());
    if (!m || !TENANT_RE.test(m[1]) || m[1] === 'www' || m[1] === 'hiring') return null;
    return `https://${m[1]}.workllama.com`;
  } catch {
    return null;
  }
}

/** The tenant's company code, or null when absent/malformed. */
export function resolveCode(entry) {
  const code = entry?.workllama?.code;
  return typeof code === 'string' && CODE_RE.test(code) ? code : null;
}

function resolveJobBase(entry, origin) {
  const custom = entry?.workllama?.job_base;
  if (typeof custom === 'string') {
    try {
      const u = new URL(custom);
      if (u.protocol === 'https:') return `${u.origin}/job/`;
    } catch { /* fall through to the default */ }
  }
  return `${origin}/atsuser/jobdetails/`;
}

function formatLocation(facility) {
  return [facility?.city, facility?.state, facility?.country]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean)
    .join(', ');
}

/**
 * Normalize one page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} jobBase  prefix a posting id is appended to
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseWorkLlamaPage(json, company, jobBase) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  if (typeof json !== 'object' || !('publishedJobs' in json)) {
    throw new Error(`workllama: expected publishedJobs[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = Array.isArray(json.publishedJobs) ? json.publishedJobs : [];
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.jobPostingName === 'string' ? row.jobPostingName.trim() : '';
    if (!title || row.jobPostingId == null || row.jobPostingId === '') continue;
    const id = safeEncodeURIComponent(row.jobPostingId);
    if (id === null) continue;
    const job = { title, url: jobBase + id, company, location: formatLocation(row.facility), postedAt: toEpochMs(row.jobPublishDTTM) };
    const description = typeof row.jobPostingDescription === 'string' ? htmlToText(row.jobPostingDescription) : '';
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof json.resultCount === 'number' ? json.resultCount : null, rows: rows.length };
}

function buildBody(pageNumber) {
  return JSON.stringify({
    pageSize: PAGE_SIZE,
    pageNumber,
    jobParamRequests: [],
    locationInfo: { latLong: {}, locationType: '', location: '', locShortName: '', radius: 3250 },
    sortCriteria: { sortOrderAsc: false, sortField: 'JobPosting.jobPublishDTTM' },
  });
}

/** @type {Provider} */
export default {
  id: 'workllama',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin && resolveCode(entry) ? { url: `${origin}/atsuser/` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`workllama: cannot derive the tenant for ${entry.name} — careers_url must be https://<tenant>.workllama.com`);
    const code = resolveCode(entry);
    if (!code) throw new Error(`workllama: ${entry.name} needs workllama.code (the tenant's company code)`);
    const company = entry.name || 'WorkLlama';
    const jobBase = resolveJobBase(entry, origin);
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const url = `${origin}/wl-jobs-svc/api/v2/jobpostings/${code}`;

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', origin, referer: `${origin}/atsuser/` },
          body: buildBody(page),
          redirect: 'error',
        });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ workllama: ${company} page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseWorkLlamaPage(json, company, jobBase);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (parsed.rows < PAGE_SIZE || (parsed.total !== null && page * PAGE_SIZE >= parsed.total)) break;
      if (page === maxPages && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ workllama: ${company} stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
