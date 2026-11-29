// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Microsoft careers provider — hits the public Eightfold PCSX JSON search API
// on apply.careers.microsoft.com (GET, paginated, zero-auth).
//
// Endpoint:
//   https://apply.careers.microsoft.com/api/pcsx/search
//   ?domain=microsoft.com&start=<n>&sort_by=timestamp
//
// Response shape:
//   { data: { positions: [...], count: <total> } }
//
// Position fields:
//   id: 1970393556999181
//   name: "SAP Cloud Solution Architect"
//   locations: ["United States, Multiple Locations, Multiple Locations", "United States, Washington, Redmond"]
//   standardizedLocations: ["US", "Redmond, WA, US"]
//   postedTs / creationTs: epoch seconds
//   workLocationOption: "onsite" | "hybrid" | "remote"
//   atsJobId / displayJobId: "200055890"
//   positionUrl: "/careers/job/1970393556999181"
//
// Paging & limits:
//   Server caps page size at 10. Requesting larger num is ignored.
//   Total board is ~2,370+ active jobs (~238 requests).
//   The first response sets visitor cookies (_vs, _vscid). Replaying them on
//   subsequent requests avoids 429 rate limiting.
//   Inter-page delay: 250ms with 2 concurrent workers (matching eightfold PCSX pacing).

import dns from 'node:dns';
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // ignore
}

import { BROWSER_LIKE_USER_AGENT, fetchResponseWithRetry, sleep } from './_http.mjs';
import { report } from './_slicing.mjs';

export const BASE_URL = 'https://apply.careers.microsoft.com';
export const SEARCH_API_URL = `${BASE_URL}/api/pcsx/search`;
export const PAGE_SIZE = 10;
export const DEFAULT_MAX_PAGES = 500;
export const MAX_PAGES_CAP = 1000;
export const PCSX_PAGE_DELAY_MS = 250;
export const PCSX_CONCURRENCY = 2;
export const PCSX_NO_COOKIE_DELAY_MS = 2000;
export const RETRY_POLICY = { retries: 4, baseDelayMs: 2000, maxDelayMs: 10000 };
export const DEFAULT_BUDGET_MS = 240000;

export function buildSearchUrl(start = 0, location = '', domain = 'microsoft.com') {
  const params = new URLSearchParams();
  if (domain) params.set('domain', domain);
  params.set('query', '');
  if (location) params.set('location', location);
  params.set('start', String(start));
  params.set('sort_by', 'timestamp');
  return `${SEARCH_API_URL}?${params.toString()}`;
}

export function buildJobUrl(id, base = BASE_URL) {
  return `${base.replace(/\/+$/, '')}/careers/job/${encodeURIComponent(id)}`;
}

export function formatLocations(locations) {
  if (!Array.isArray(locations)) return '';
  const parts = [];
  for (const loc of locations) {
    if (typeof loc === 'string' && loc.trim()) parts.push(loc.trim());
  }
  return [...new Set(parts)].join(' · ');
}

export function epochSecondsToMs(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n * 1000);
}

/**
 * Pure parser for one search response.
 * @param {unknown} json
 * @param {string} [base]
 * @param {string} [companyName]
 * @returns {Array<{title: string, url: string, apply_url: string, company: string, location: string, postedAt?: number, workplace_type?: string, id?: string}>}
 */
export function parseMicrosoftResponse(json, base = BASE_URL, companyName = 'Microsoft') {
  const positions = /** @type {any} */ (json)?.data?.positions;
  if (!Array.isArray(positions)) return [];

  const out = [];
  for (const p of positions) {
    if (!p || typeof p !== 'object') continue;
    const title = typeof p.name === 'string' ? p.name.trim() : '';
    const pid = p.id != null ? `${p.id}`.trim() : '';
    if (!title || !pid) continue;

    let url = '';
    try {
      const fallback = new URL(`/careers/job/${encodeURIComponent(pid)}`, base);
      const fromApi = typeof p.positionUrl === 'string' && p.positionUrl.startsWith('/')
        ? new URL(p.positionUrl, base)
        : null;
      url = (fromApi && fromApi.origin === fallback.origin ? fromApi : fallback).href;
    } catch {
      continue;
    }

    /** @type {{title: string, url: string, apply_url: string, company: string, location: string, postedAt?: number, workplace_type?: string, id?: string}} */
    const job = {
      title,
      url,
      apply_url: url,
      company: companyName,
      location: formatLocations(p.locations),
      id: pid,
    };

    const postedAt = epochSecondsToMs(p.postedTs) ?? epochSecondsToMs(p.creationTs);
    if (postedAt !== undefined) job.postedAt = postedAt;

    if (typeof p.workLocationOption === 'string' && p.workLocationOption.trim()) {
      job.workplace_type = p.workLocationOption.trim().toLowerCase();
    }

    out.push(job);
  }
  return out;
}

function resolveMaxPages(entry, ctx, fallback = DEFAULT_MAX_PAGES) {
  const v = entry?.max_pages;
  const fromEntry = Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : fallback;
  const hint = Number(ctx?.maxPages);
  return Number.isFinite(hint) && hint > 0 ? Math.min(fromEntry, Math.floor(hint)) : fromEntry;
}

/** @type {Provider} */
export default {
  id: 'microsoft',

  detect(entry) {
    if (entry?.provider === 'microsoft') return { url: SEARCH_API_URL };
    const url = entry?.careers_url || entry?.url || '';
    if (/apply\.careers\.microsoft\.com|careers\.microsoft\.com/i.test(url)) {
      return { url: SEARCH_API_URL };
    }
    if (typeof entry?.name === 'string' && entry.name.toLowerCase() === 'microsoft') {
      return { url: SEARCH_API_URL };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const company = entry?.name || 'Microsoft';
    const location = typeof entry?.microsoft?.location === 'string'
      ? entry.microsoft.location.trim()
      : (typeof entry?.location === 'string' ? entry.location.trim() : '');
    const domain = entry?.microsoft?.domain || 'microsoft.com';
    const maxPages = resolveMaxPages(entry, ctx, DEFAULT_MAX_PAGES);

    let base = BASE_URL;
    try {
      if (entry?.careers_url) {
        const u = new URL(entry.careers_url);
        if (u.protocol === 'https:') base = u.origin;
      }
    } catch {
      // keep BASE_URL
    }

    const budgetMs = Number(ctx?.budgetMs) > 0 ? Number(ctx.budgetMs) : DEFAULT_BUDGET_MS;
    const deadline = Date.now() + budgetMs;
    let cookie = '';
    let timedOut = false;

    /** Fetch one page with retry and cookie tracking */
    const fetchPage = async (page) => {
      const apiUrl = buildSearchUrl(page * PAGE_SIZE, location, domain);
      /** @type {Record<string, string>} */
      const headers = { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json' };
      if (cookie) headers.Cookie = cookie;

      const res = await fetchResponseWithRetry(ctx, apiUrl, { redirect: 'error', headers }, RETRY_POLICY);
      if (!cookie && typeof res?.headers?.getSetCookie === 'function') {
        cookie = res.headers.getSetCookie().map((c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
      }
      const json = await res.json();
      const count = json?.data?.count;
      const positions = json?.data?.positions;
      return {
        jobs: parseMicrosoftResponse(json, base, company),
        total: typeof count === 'number' && Number.isFinite(count) ? count : null,
        ended: !Array.isArray(positions) || positions.length < PAGE_SIZE,
      };
    };

    // Page 0
    const first = await fetchPage(0);
    const byUrl = new Map();
    for (const job of first.jobs) byUrl.set(job.url, job);

    const total = first.total;
    let ended = first.ended;
    const pages = total === null ? maxPages : Math.min(maxPages, Math.ceil(total / PAGE_SIZE));
    const delayMs = cookie ? PCSX_PAGE_DELAY_MS : PCSX_NO_COOKIE_DELAY_MS;
    let next = 1;

    const worker = async () => {
      while (!ended && next < pages) {
        if (Date.now() > deadline) {
          timedOut = true;
          return;
        }
        const page = next++;
        await sleep(delayMs, ctx);
        const r = await fetchPage(page);
        for (const job of r.jobs) byUrl.set(job.url, job);
        if (r.ended) ended = true;
      }
    };

    const workerCount = Math.min(cookie ? PCSX_CONCURRENCY : 1, Math.max(1, pages - 1));
    await Promise.all(Array.from({ length: workerCount }, worker));

    const capped = total !== null && maxPages * PAGE_SIZE < total;
    if (total !== null && byUrl.size < total && (timedOut || capped)) {
      const why = timedOut ? `the ${budgetMs / 1000}s time budget` : `max_pages=${maxPages}`;
      console.warn(`⚠️  microsoft: truncated at ${why} (${byUrl.size} of ${total} jobs)`);
    }

    return report([...byUrl.values()], { total, truncated: timedOut || capped });
  },
};
