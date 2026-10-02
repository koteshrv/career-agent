// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// PyjamaHR provider — the public careers API behind every board embedded from
// `https://app.pyjamahr.com/careers?company=<name>&company_uuid=<uuid>` (GET,
// DRF page-number pagination, 10 rows per page, no auth). One module for all
// tenants: the tenant is `pyjamahr: { company_uuid }` on the entry (with an
// explicit `provider: pyjamahr`), or the `company_uuid` query parameter of a
// careers_url on app.pyjamahr.com.
//
// The list carries no description or date (both need a per-job call), so
// neither is returned.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API = 'https://api.pyjamahr.com/api/career/jobs/';
const APP = 'https://app.pyjamahr.com/careers';
const DEFAULT_MAX_PAGES = 50; // 7 pages (63 jobs) seen live
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;
const UUID_RE = /^[A-Za-z0-9]{6,40}$/;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** Tenant uuid from `pyjamahr.company_uuid` or an app.pyjamahr.com URL; null when neither is usable. */
export function resolveCompanyUuid(entry) {
  const explicit = entry?.pyjamahr?.company_uuid;
  if (typeof explicit === 'string' && UUID_RE.test(explicit)) return explicit;
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.hostname !== 'app.pyjamahr.com') return null;
    const id = u.searchParams.get('company_uuid') || '';
    return UUID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Normalize one page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} uuid
 * @returns {{ jobs: import('./_types.js').Job[], rows: number, hasNext: boolean }}
 */
export function parsePyjamaHrResponse(json, company, uuid) {
  if (json == null) return { jobs: [], rows: 0, hasNext: false };
  if (typeof json !== 'object' || !Array.isArray(json.results)) {
    throw new Error(`pyjamahr: expected results[], got ${typeof json === 'object' ? `keys [${Object.keys(json).join(', ')}]` : typeof json}`);
  }
  const jobs = [];
  for (const row of json.results) {
    if (!row || row.published_internally === true) continue;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || row.id == null || row.id === '') continue;
    const id = safeEncodeURIComponent(row.id);
    if (id === null) continue;
    const location = typeof row.location === 'string' && row.location.trim()
      ? row.location.trim()
      : [row.country].filter((s) => typeof s === 'string' && s.trim()).join('');
    jobs.push({
      title,
      url: `${APP}?company=${encodeURIComponent(company)}&job_id=${id}&company_uuid=${encodeURIComponent(uuid)}`,
      company,
      location,
    });
  }
  return { jobs, rows: json.results.length, hasNext: typeof json.next === 'string' && json.next !== '' };
}

/** @type {Provider} */
export default {
  id: 'pyjamahr',

  detect(entry) {
    const uuid = resolveCompanyUuid(entry);
    return uuid ? { url: `${APP}?company_uuid=${uuid}` } : null;
  },

  async fetch(entry, ctx) {
    const uuid = resolveCompanyUuid(entry);
    if (!uuid) throw new Error(`pyjamahr: cannot derive the tenant for ${entry.name} — set pyjamahr.company_uuid or a careers_url on app.pyjamahr.com with company_uuid`);
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `${API}?company_uuid=${encodeURIComponent(uuid)}&page=${page}&is_careers_page=true`;
      let json;
      try {
        json = await fetchJsonWithRetry(ctx, url, { headers: { accept: 'application/json' }, redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ pyjamahr: ${entry.name} page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      const parsed = parsePyjamaHrResponse(json, entry.name, uuid);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (parsed.rows === 0 || !parsed.hasNext) break;
      if (page === maxPages && !probing) console.warn(`⚠️ pyjamahr: ${entry.name} stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    }
    return jobs;
  },
};
