// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Hirist provider — India tech and IT recruitment platform (part of Info Edge).
// Public API: `https://gladiator.hirist.tech/job/category/?categoryId=<id>&page=<p>&size=<size>`
// with header `version: 2`.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_BASE = 'https://gladiator.hirist.tech';
const WEB_BASE = 'https://www.hirist.tech';

const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 5;
const MAX_PAGES_CAP = 50;
const INTER_PAGE_DELAY_MS = 10000;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Strips company prefix from title when formatted as `<Company> - <Title>`.
 * @param {string} title
 * @param {string} company
 * @returns {string}
 */
export function cleanTitle(title, company) {
  const t = String(title || '').trim();
  const c = String(company || '').trim();
  if (!c || !t) return t;
  const prefix = `${c} - `;
  if (t.toLowerCase().startsWith(prefix.toLowerCase())) {
    return t.slice(prefix.length).trim() || t;
  }
  return t;
}

/**
 * Normalizes one page of Hirist jobs. Exported for tests.
 * @param {any[]} list
 * @param {string} [defaultCompany]
 * @returns {import('./_types.js').Job[]}
 */
export function parseHiristJobs(list, defaultCompany = '') {
  if (list == null) return [];
  if (!Array.isArray(list)) {
    throw new Error(`hirist: expected array of jobs in data, got ${typeof list}`);
  }
  const jobs = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const rawTitle = typeof row.title === 'string' ? row.title.trim() : '';
    if (!rawTitle || row.id == null || row.id === '') continue;
    const id = safeEncodeURIComponent(row.id);
    if (id === null) continue;
    if (seen.has(id)) continue;
    seen.add(id);

    const company = (typeof row.companyData?.companyName === 'string' && row.companyData.companyName.trim())
      ? row.companyData.companyName.trim()
      : defaultCompany;

    const title = cleanTitle(rawTitle, company);

    // Locations
    let location = '';
    const locArr = Array.isArray(row.locations) ? row.locations : Array.isArray(row.location) ? row.location : [];
    if (locArr.length > 0) {
      const names = locArr
        .map(l => (typeof l?.name === 'string' ? l.name.trim() : ''))
        .filter(n => n && !/^any location$/i.test(n) && !/^others$/i.test(n));
      location = [...new Set(names)].join('; ');
    }

    const postedAt = typeof row.createdTimeMs === 'number' && Number.isFinite(row.createdTimeMs) && row.createdTimeMs > 0
      ? row.createdTimeMs
      : (typeof row.createdTime === 'number' && Number.isFinite(row.createdTime) && row.createdTime > 0 ? row.createdTime : undefined);

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${WEB_BASE}/j/${id}.html`,
      company,
      location,
      postedAt,
    };

    if (row.workFromHome === 1 || /^remote$/i.test(location)) {
      job.workMode = 'remote';
    }

    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'hirist',

  detect(entry) {
    if (entry?.provider === 'hirist') {
      return { url: 'https://www.hirist.tech' };
    }
    const raw = entry?.careers_url || entry?.url || entry?.api;
    if (typeof raw === 'string') {
      try {
        const u = new URL(raw);
        if (u.hostname === 'www.hirist.tech' || u.hostname === 'hirist.tech' || u.hostname === 'gladiator.hirist.tech') {
          return { url: 'https://www.hirist.tech' };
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
    const categoryId = entry?.hirist?.categoryId || entry?.categoryId || 1;

    const jobs = [];
    const seen = new Set();
    const pageSize = PAGE_SIZE;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      const url = `${API_BASE}/job/category/?categoryId=${categoryId}&page=${page}&size=${pageSize}`;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, {
          headers: {
            accept: 'application/json',
            version: '2',
          },
          redirect: 'error',
        });
      } catch (err) {
        if (probing || page === 0) throw err;
        console.warn(`⚠️ hirist: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      if (json == null) break;
      const rows = Array.isArray(json.data) ? json.data : [];
      const parsed = parseHiristJobs(rows, defaultCompany);

      for (const job of parsed) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      const hasMore = json?.hasMore === true;
      if (rows.length === 0 || !hasMore) break;
      if (page === maxPages - 1 && !probing) {
        console.warn(`⚠️ hirist: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
      }
    }

    return jobs;
  },
};
