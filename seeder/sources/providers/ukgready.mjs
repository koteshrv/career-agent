// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// UKG Ready provider — adapts UKG Ready (formerly Kronos Workforce Ready) career portals.
// Distinct from UKG Pro / UltiPro (handled by ultipro.mjs).
//
// Board format: <host>/<tenant>, e.g. "secure4.saashr.com/6162397"
// Career portal: https://<host>/ta/<tenant>.careers
// API endpoints:
//   listing: https://<host>/ta/rest/ui/recruitment/companies/%7C<tenant>/job-requisitions?offset=<page>&size=<size>
//   detail:  https://<host>/ta/rest/ui/recruitment/companies/%7C<tenant>/job-requisitions/<id>
// Note: `offset` is a 1-based page number (1, 2, 3...), not a row index.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 40;
const INTER_PAGE_DELAY_MS = 500;

const ALLOWED_HOST_RE = /(^|\.)(saashr\.com|entertimeonline\.com|yourpayrollhr\.com|workforceready\.[a-z.]+|mykronos\.com)$/i;

export function assertUKGReadyUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`ukgready: forbidden url protocol/port: ${url}`);
  if (!ALLOWED_HOST_RE.test(u.hostname)) {
    throw new Error(`ukgready: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Extracts host and tenant from board or careers_url.
 * @param {any} entry
 * @returns {{ host: string, tenant: string } | null}
 */
export function resolveUKGReadyBoard(entry) {
  if (entry?.ukgready?.host && entry?.ukgready?.tenant) {
    return { host: String(entry.ukgready.host).toLowerCase(), tenant: String(entry.ukgready.tenant) };
  }
  if (typeof entry?.board === 'string') {
    const slash = entry.board.indexOf('/');
    if (slash > 0) {
      const host = entry.board.slice(0, slash).trim().toLowerCase();
      const tenant = entry.board.slice(slash + 1).trim();
      if (ALLOWED_HOST_RE.test(host) && tenant) {
        return { host, tenant };
      }
    }
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.protocol === 'https:' && !u.port && ALLOWED_HOST_RE.test(u.hostname)) {
        // e.g. /ta/<tenant>.careers
        const m = /\/ta\/([^/.]+)(?:\.careers)?/i.exec(u.pathname);
        if (m) {
          return { host: u.hostname.toLowerCase(), tenant: m[1] };
        }
      }
    } catch {}
  }
  return null;
}

export function formatLocation(loc, isRemote) {
  const parts = [];
  if (loc && typeof loc === 'object') {
    for (const p of [loc.city, loc.state, loc.country]) {
      const s = String(p || '').trim();
      if (s) parts.push(s);
    }
  }
  if (parts.length > 0) return parts.join(', ');
  return isRemote ? 'Remote' : '';
}

/**
 * Normalizes job requisitions into Job rows.
 * @param {any[]} list
 * @param {string} company
 * @param {{ host: string, tenant: string }} board
 * @returns {import('./_types.js').Job[]}
 */
export function parseUKGReadyJobs(list, company, board) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error(`ukgready: expected array of job_requisitions, got ${typeof list}`);
  const jobs = [];
  const seen = new Set();
  const { host, tenant } = board;

  for (const row of list) {
    const title = typeof row?.job_title === 'string' ? row.job_title.trim() : '';
    if (!title || row?.id == null || seen.has(row.id)) continue;
    const safeId = safeEncodeURIComponent(row.id);
    if (safeId === null) continue;
    seen.add(row.id);

    const isRemote = Boolean(row.is_remote_job);
    const location = formatLocation(row.location, isRemote);

    const job = {
      title,
      url: `https://${host}/ta/${tenant}.careers?ShowJob=${safeId}`,
      company,
      location,
    };
    if (row.job_description) {
      const desc = htmlToText(row.job_description);
      if (desc) job.description = desc;
    }
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'ukgready',

  detect(entry) {
    const b = resolveUKGReadyBoard(entry);
    if (!b) return null;
    return { url: `https://${b.host}/ta/${b.tenant}.careers` };
  },

  async fetch(entry, ctx) {
    const board = resolveUKGReadyBoard(entry);
    if (!board) {
      throw new Error(`ukgready: cannot derive host/tenant for ${entry.name} — provide board "host/tenant" or careers_url https://<host>/ta/<tenant>.careers`);
    }
    const { host, tenant } = board;
    const encodedTenant = encodeURIComponent(`|${tenant}`);
    const listBase = assertUKGReadyUrl(`https://${host}/ta/rest/ui/recruitment/companies/${encodedTenant}/job-requisitions`);

    const maxPages = Number.isInteger(entry.max_pages) && entry.max_pages > 0 ? entry.max_pages : DEFAULT_MAX_PAGES;
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pageLimit = Math.min(maxPages, ctxCap);

    const jobs = [];
    const seen = new Set();
    const fetchDetails = entry?.ukgready?.fetchDetails === true && ctxCap === Infinity;
    const detailLimit = entry?.ukgready?.detailLimit || 25;

    for (let page = 1; page <= pageLimit; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      const targetUrl = `${listBase}?offset=${page}&size=${PAGE_SIZE}`;
      const json = await fetchJsonWithRetry(ctx, targetUrl, {
        headers: { accept: 'application/json' },
        redirect: 'error',
      });

      const list = json?.job_requisitions;
      if (!Array.isArray(list) || list.length === 0) break;

      const pageJobs = parseUKGReadyJobs(list, entry.name, board);
      let fresh = 0;
      for (const j of pageJobs) {
        if (!seen.has(j.url)) {
          seen.add(j.url);
          fresh++;
          jobs.push(j);
        }
      }

      const total = json?._paging?.total;
      if (typeof total === 'number' && jobs.length >= total) break;
      if (fresh === 0) break;
    }

    if (fetchDetails) {
      const targets = jobs.slice(0, detailLimit);
      for (const job of targets) {
        await sleep(INTER_PAGE_DELAY_MS, ctx);
        try {
          const m = /[?&]ShowJob=([^&]+)/.exec(job.url);
          if (!m) continue;
          const reqId = m[1];
          const detailUrl = assertUKGReadyUrl(`https://${host}/ta/rest/ui/recruitment/companies/${encodedTenant}/job-requisitions/${reqId}`);
          const detail = await fetchJsonWithRetry(ctx, detailUrl, {
            headers: { accept: 'application/json' },
            redirect: 'error',
          });
          const fullDesc = htmlToText(detail?.job_description);
          if (fullDesc) job.description = fullDesc;
        } catch {}
      }
    }

    return jobs;
  },
};
