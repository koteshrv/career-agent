// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// HerKey provider — Indian career platform focused on women and diverse talent
// (formerly JobsForHer).
//
// Authentication and listing:
//   1. GET https://api-prod.herkey.com/api/v1/herkey/generate-session
//      mints an anonymous JWT session token.
//   2. GET https://api-prod.herkey.com/api/v1/herkey/jobs/es_candidate_jobs?page_no=<n>&page_size=<size>
//      with header `Authorization: Token <session_id>` returns open job postings.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const SESSION_URL = 'https://api-prod.herkey.com/api/v1/herkey/generate-session';
const JOBS_URL = 'https://api-prod.herkey.com/api/v1/herkey/jobs/es_candidate_jobs';
const BASE_JOB_URL = 'https://www.herkey.com/jobs';

const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 10;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 3000;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  // HerKey formats dates like '2026-11-13 15:27:18' without timezone (IST)
  const s = String(value).trim().replace(' ', 'T') + '+05:30';
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Maps HerKey work_mode picklist to standard values.
 * @param {string} [mode]
 * @returns {'remote' | 'hybrid' | 'onsite' | undefined}
 */
export function mapWorkMode(mode) {
  if (!mode || typeof mode !== 'string') return undefined;
  switch (mode.trim().toLowerCase()) {
    case 'work_from_home':
    case 'remote':
      return 'remote';
    case 'hybrid':
      return 'hybrid';
    case 'work_from_office':
    case 'onsite':
      return 'onsite';
    default:
      return undefined;
  }
}

/**
 * Normalizes a list of HerKey jobs. Exported for tests.
 * @param {any[]} list
 * @param {string} [defaultCompany]
 * @returns {import('./_types.js').Job[]}
 */
export function parseHerKeyJobs(list, defaultCompany = '') {
  if (list == null) return [];
  if (!Array.isArray(list)) {
    throw new Error(`herkey: expected jobs array in body, got ${typeof list}`);
  }
  const jobs = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '') continue;
    const id = safeEncodeURIComponent(row.id);
    if (id === null) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    const company = (typeof row.company_name === 'string' && row.company_name.trim())
      ? row.company_name.trim()
      : defaultCompany;

    const url = (typeof row.redirect_url === 'string' && row.redirect_url.trim().startsWith('http'))
      ? row.redirect_url.trim()
      : `${BASE_JOB_URL}/${id}`;

    let location = '';
    if (typeof row.location_name === 'string') {
      const loc = row.location_name.trim();
      if (loc && !/^any$/i.test(loc)) {
        location = loc;
      }
    }

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url,
      company,
      location,
      postedAt: toEpochMs(row.created_on || row.modified_on),
    };

    const workMode = mapWorkMode(row.work_mode);
    if (workMode) {
      job.workMode = workMode;
    }

    const desc = [row.responsibilities, row.requirements]
      .filter((s) => typeof s === 'string' && s.trim())
      .join('\n\n');
    const description = htmlToText(desc);
    if (description) {
      job.description = description;
    }

    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'herkey',

  detect(entry) {
    if (entry?.provider === 'herkey') {
      return { url: 'https://www.herkey.com/jobs' };
    }
    const raw = entry?.careers_url || entry?.url || entry?.api;
    if (typeof raw === 'string') {
      try {
        const u = new URL(raw);
        if (u.hostname === 'www.herkey.com' || u.hostname === 'herkey.com') {
          return { url: 'https://www.herkey.com/jobs' };
        }
      } catch {
        return null;
      }
    }
    return null;
  },

  async fetch(entry, ctx) {
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const defaultCompany = entry?.company || entry?.name || '';

    // 1. Generate anonymous session
    const sessionRes = await fetchJsonWithRetry(ctx, SESSION_URL, {
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
    const sessionId = sessionRes?.body?.session_id;
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error(`herkey: failed to obtain session token from generate-session API`);
    }

    // 2. Fetch pages
    const jobs = [];
    const seen = new Set();
    const pageSize = PAGE_SIZE;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      const url = `${JOBS_URL}?page_no=${page}&page_size=${pageSize}`;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, {
          headers: {
            accept: 'application/json',
            authorization: `Token ${sessionId}`,
          },
          redirect: 'error',
        });
      } catch (err) {
        if (probing || page === 1) throw err;
        console.warn(`⚠️ herkey: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      if (json == null) break;
      const rows = Array.isArray(json.body) ? json.body : [];
      const parsed = parseHerKeyJobs(rows, defaultCompany);

      for (const job of parsed) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      const hasNext = json?.pagination?.has_next === true;
      if (rows.length === 0 || !hasNext) break;
      if (page === maxPages && !probing) {
        console.warn(`⚠️ herkey: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
      }
    }

    return jobs;
  },
};
