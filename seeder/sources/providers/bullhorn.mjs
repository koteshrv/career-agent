// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bullhorn provider — adapts Bullhorn ATS public REST API for career boards.
// The public API is unauthenticated, keyed by customer cluster/swimlane (cls)
// and public alphanumeric corporation token (corpToken).
//
// Endpoint: https://public-rest<cls>.bullhornstaffing.com/rest-services/<corpToken>/search/JobOrder
// One search/JobOrder call returns open jobs with full HTML publicDescription,
// structured address, dateAdded, and employmentType.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PAGE_SIZE = 500;
const DEFAULT_MAX_PAGES = 40;
const INTER_PAGE_DELAY_MS = 1_000;

function toEpochMs(value) {
  if (value == null || value === 0) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function assertBullhornUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`bullhorn: forbidden url protocol/port: ${url}`);
  if (!/^public-rest\d+\.bullhornstaffing\.com$/i.test(u.hostname)) {
    throw new Error(`bullhorn: forbidden url host: ${u.hostname}`);
  }
  return url;
}

export function resolveBoard(entry) {
  if (entry?.bullhorn?.cls && entry?.bullhorn?.corpToken) {
    return { cls: String(entry.bullhorn.cls), corpToken: String(entry.bullhorn.corpToken) };
  }
  if (typeof entry?.board === 'string') {
    const colon = entry.board.indexOf(':');
    if (colon > 0) {
      const cls = entry.board.slice(0, colon).trim();
      const corpToken = entry.board.slice(colon + 1).trim();
      if (cls && corpToken) return { cls, corpToken };
    }
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.protocol === 'https:' && !u.port) {
        const m = /^public-rest(\d+)\.bullhornstaffing\.com$/i.exec(u.hostname.toLowerCase());
        if (m) {
          const pathParts = u.pathname.split('/').filter(Boolean);
          const restIdx = pathParts.indexOf('rest-services');
          if (restIdx >= 0 && pathParts.length > restIdx + 1) {
            return { cls: m[1], corpToken: pathParts[restIdx + 1] };
          }
        }
      }
    } catch {}
  }
  return null;
}

export function formatLocation(addr) {
  if (!addr || typeof addr !== 'object') return '';
  const parts = [];
  for (const p of [addr.city, addr.state]) {
    const s = String(p || '').trim();
    if (s) parts.push(s);
  }
  if (parts.length > 0) return parts.join(', ');
  return String(addr.countryName || addr.country || '').trim();
}

export function formatEmploymentType(t) {
  if (typeof t !== 'string') return undefined;
  const s = t.toLowerCase();
  if (s.includes('intern')) return 'internship';
  if (s.includes('part-time') || s.includes('part time')) return 'part_time';
  if (s.includes('contract') || s.includes('temp') || s.includes('seasonal')) return 'contract';
  if (s.includes('full-time') || s.includes('full time') || s.includes('permanent') || s.includes('direct hire')) return 'full_time';
  return undefined;
}

/**
 * Normalizes Bullhorn JobOrder rows. Exported for tests.
 * @param {any[]} data
 * @param {string} company
 * @param {string} cls
 * @param {string} corpToken
 * @returns {import('./_types.js').Job[]}
 */
export function parseBullhornJobs(data, company, cls, corpToken) {
  if (data == null) return [];
  if (!Array.isArray(data)) {
    throw new Error(`bullhorn: expected array of jobs, got ${typeof data}`);
  }
  const jobs = [];
  const seen = new Set();
  for (const row of data) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    if (!title || row?.id == null || row?.id === 0 || seen.has(row.id)) continue;
    const safeId = safeEncodeURIComponent(row.id);
    if (safeId === null) continue;
    seen.add(row.id);

    const job = {
      title,
      url: `https://public-rest${cls}.bullhornstaffing.com/rest-services/${corpToken}/entity/JobOrder/${safeId}`,
      company,
      location: formatLocation(row.address),
      postedAt: toEpochMs(row.dateAdded),
    };
    const desc = htmlToText(row.publicDescription);
    if (desc) job.description = desc;
    const empType = formatEmploymentType(row.employmentType);
    if (empType) job.employment_type = empType;
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'bullhorn',

  detect(entry) {
    const b = resolveBoard(entry);
    if (!b) return null;
    return { url: `https://public-rest${b.cls}.bullhornstaffing.com/rest-services/${b.corpToken}/` };
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) {
      throw new Error(`bullhorn: cannot derive cls/corpToken for ${entry.name} — provide board "cls:corpToken" or careers_url https://public-rest<cls>.bullhornstaffing.com/rest-services/<corpToken>/`);
    }
    const { cls, corpToken } = board;
    const baseUrl = `https://public-rest${cls}.bullhornstaffing.com/rest-services/${corpToken}/search/JobOrder`;
    assertBullhornUrl(baseUrl);

    const maxPages = Number.isInteger(entry.max_pages) && entry.max_pages > 0 ? entry.max_pages : DEFAULT_MAX_PAGES;
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pageLimit = Math.min(maxPages, ctxCap);

    const jobs = [];
    const seen = new Set();
    let start = 0;

    for (let page = 0; page < pageLimit; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const q = new URLSearchParams({
        query: '(isOpen:1)',
        fields: 'id,title,publicDescription,address(city,state,countryName),dateAdded,employmentType',
        sort: '-dateAdded',
        count: String(PAGE_SIZE),
        start: String(start),
      });
      const targetUrl = `${baseUrl}?${q.toString()}`;
      const json = await fetchJsonWithRetry(ctx, targetUrl, {
        headers: { accept: 'application/json' },
        redirect: 'error',
      });

      if (json == null) break;
      const data = json.data;
      if (!Array.isArray(data)) {
        if (typeof json === 'object' && json.errorMessage) {
          throw new Error(`bullhorn: ${json.errorMessage} (${json.errorCode || 'error'})`);
        }
        throw new Error(`bullhorn: expected response with data array, got ${typeof json}`);
      }
      if (data.length === 0) break;

      let pageJobs = parseBullhornJobs(data, entry.name, cls, corpToken);
      let fresh = 0;
      for (const j of pageJobs) {
        if (!seen.has(j.url)) {
          seen.add(j.url);
          fresh++;
          jobs.push(j);
        }
      }

      start += data.length;
      if (typeof json.total === 'number' && start >= json.total) break;
      if (fresh === 0) break;
    }

    return jobs;
  },
};
