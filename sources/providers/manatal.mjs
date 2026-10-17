// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Manatal provider (→ tracked_companies) — the open career-page API behind
// every hosted Manatal board on careers-page.com:
// `GET https://api.manatal.com/open/v3/career-page/<org>/jobs/` (no auth,
// DRF page-number pagination, full description inline). The org slug comes
// from `careers_url`: either `https://www.careers-page.com/<org>` or the
// tenant form `https://<org>.careers-page.com`.
//
// Orgs on Manatal's newer "advanced" career page return HTTP 404
// ("Legacy career page is not enabled") — that board is SSR-only and is not
// covered by this module.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_BASE = 'https://api.manatal.com/open/v3/career-page';
const BOARD_BASE = 'https://www.careers-page.com';
const ORG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PAGE_SIZE = 100; // the API honours page_size (33-job board came back in one page live)
const DEFAULT_MAX_PAGES = 20; // 2,000 jobs — far above any SMB board seen live
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** Org slug from careers_url (`www.careers-page.com/<org>` or `<org>.careers-page.com`), or null. */
export function resolveOrg(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (host === 'www.careers-page.com' || host === 'careers-page.com') {
      const org = (u.pathname.split('/').filter(Boolean)[0] || '').toLowerCase();
      return ORG_RE.test(org) ? org : null;
    }
    const m = /^([a-z0-9_-]+)\.careers-page\.com$/.exec(host);
    if (!m || !ORG_RE.test(m[1]) || m[1] === 'www') return null;
    return m[1];
  } catch {
    return null;
  }
}

/**
 * Normalize one DRF page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} org
 * @returns {{ jobs: import('./_types.js').Job[], hasNext: boolean, rows: number }}
 */
export function parseManatalPage(json, company, org) {
  if (json == null) return { jobs: [], hasNext: false, rows: 0 };
  if (typeof json !== 'object' || !Array.isArray(json.results)) {
    throw new Error(`manatal: expected results[], got ${typeof json === 'object' ? `keys [${Object.keys(json).join(', ')}]` : typeof json}`);
  }
  const jobs = [];
  for (const row of json.results) {
    const title = typeof row?.position_name === 'string' ? row.position_name.trim() : '';
    if (!title) continue;
    const hash = safeEncodeURIComponent(row.hash);
    if (hash === null || !row.hash) continue;
    const location = typeof row.location_display === 'string' && row.location_display.trim()
      ? row.location_display.trim()
      : [row.city, row.state, row.country].map((p) => String(p || '').trim()).filter(Boolean).join(', ');
    const job = {
      title,
      url: `${BOARD_BASE}/${encodeURIComponent(org)}/job/${hash}`,
      company,
      location,
    };
    const description = htmlToText(row.description);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, hasNext: typeof json.next === 'string' && json.next !== '', rows: json.results.length };
}

/** @type {Provider} */
export default {
  id: 'manatal',

  detect(entry) {
    const org = resolveOrg(entry);
    return org ? { url: `${BOARD_BASE}/${org}` } : null;
  },

  async fetch(entry, ctx) {
    const org = resolveOrg(entry);
    if (!org) throw new Error(`manatal: cannot derive the organization for ${entry.name} — careers_url must be https://www.careers-page.com/<org> or https://<org>.careers-page.com`);
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      // Built against the fixed API host — the payload's own `next` link is
      // never followed (it points at a different host, and it's untrusted).
      const url = `${API_BASE}/${encodeURIComponent(org)}/jobs/?page_size=${PAGE_SIZE}&page=${page}`;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, { headers: { accept: 'application/json' }, redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ manatal: ${entry.name} page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      const parsed = parseManatalPage(json, entry.name, org);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (parsed.rows === 0 || !parsed.hasNext) break;
      if (page === maxPages && !probing) console.warn(`⚠️ manatal: ${entry.name} stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    }
    return jobs;
  },
};
