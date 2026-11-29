// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// PeopleStrong provider — the public candidate portal every PeopleStrong
// customer gets at `https://<tenant>.peoplestrong.com` (POST, offset-paged, no
// auth). One module for all tenants; the tenant is the subdomain of
// `careers_url`, auto-detected on `*.peoplestrong.com`.
//
// The server returns at most 99 rows per request whatever `limit` asks for,
// and a large tenant (Bajaj Finance: ~9,700 postings) needs ~100 requests, so
// after the first page reports the total the rest are fetched a few at a time
// to stay inside the caller's 300 s timeout. No description in the list.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { report } from './_slicing.mjs';

const PAGE_SIZE = 99; // the server returns at most 99 rows, so stepping by 100 would skip one per page
const DEFAULT_MAX_PAGES = 150;
const MAX_PAGES_CAP = 500;
const CONCURRENCY = 4;
const INTER_BATCH_DELAY_MS = 200;
const PAGE_TIMEOUT_MS = 30_000;
const TIME_BUDGET_MS = 240_000;
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** `https://<tenant>.peoplestrong.com` from careers_url, or null. Only that host shape is ever requested. */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = /^([a-z0-9-]+)\.peoplestrong\.com$/.exec(u.hostname.toLowerCase());
    if (!m || !TENANT_RE.test(m[1]) || m[1] === 'www') return null;
    return `https://${m[1]}.peoplestrong.com`;
  } catch {
    return null;
  }
}

// "India>ASSAM>East>Nalbari>Nalbari>Tier 4" + city "Nalbari" → "Nalbari, ASSAM, India"
function formatLocation(row) {
  const path = typeof row?.locationHierarchyComplete === 'string' ? row.locationHierarchyComplete.split('>').map((p) => p.trim()) : [];
  const city = String(row?.locationHierarchy || '').trim();
  return [...new Set([city, path[1], path[0]].filter(Boolean))].join(', ');
}

/**
 * Normalize one page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} origin
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parsePeopleStrongResponse(json, company, origin) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  if (typeof json !== 'object' || !('response' in json)) {
    throw new Error(`peoplestrong: expected response[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const rows = Array.isArray(json.response) ? json.response : [];
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.jobTitle === 'string' ? row.jobTitle.trim() : '';
    if (!title || !row.jobCode) continue;
    const code = safeEncodeURIComponent(row.jobCode);
    if (code === null) continue;
    jobs.push({
      title,
      url: `${origin}/job/detail/${code}`,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.jobPostedDate),
    });
  }
  return { jobs, total: typeof json.totalRecords === 'number' ? json.totalRecords : null, rows: rows.length };
}

/** @type {Provider} */
export default {
  id: 'peoplestrong',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/home` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`peoplestrong: cannot derive the tenant for ${entry.name} — careers_url must be https://<tenant>.peoplestrong.com`);
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const started = Date.now();

    const fetchPage = (page) => fetchJsonWithRetry(ctx, `${origin}/api/cp/rest/altone/cp/jobs/v1?offset=${page * PAGE_SIZE}&limit=${PAGE_SIZE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
      redirect: 'error',
      timeoutMs: PAGE_TIMEOUT_MS,
    });

    const jobs = [];
    const seen = new Set();
    const take = (parsed) => {
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
    };

    const first = parsePeopleStrongResponse(await fetchPage(0), entry.name, origin);
    take(first);
    if (first.rows === 0 || first.total === null) return report(jobs, { total: first.total });

    // Our own ceiling bounds the walk; the source's total only shortens it.
    const pages = Math.min(Math.ceil(first.total / PAGE_SIZE), maxPages);
    for (let page = 1; page < pages; page += CONCURRENCY) {
      if (Date.now() - started > TIME_BUDGET_MS) {
        console.warn(`⚠️ peoplestrong: ${entry.name} stopped at page ${page} of ${pages} to stay inside the caller's timeout (keeping ${jobs.length} jobs)`);
        return report(jobs, { total: first.total, truncated: true });
      }
      await sleep(INTER_BATCH_DELAY_MS, ctx);
      const batch = [];
      for (let p = page; p < Math.min(page + CONCURRENCY, pages); p++) batch.push(p);
      const results = await Promise.allSettled(batch.map(fetchPage));
      for (let i = 0; i < results.length; i++) {
        const res = results[i];
        if (res.status === 'rejected') {
          // A probe must see the original rejection; a real scan keeps what it has.
          if (probing) throw res.reason;
          console.warn(`⚠️ peoplestrong: ${entry.name} page ${batch[i] + 1} failed — ${res.reason?.message} (keeping ${jobs.length} jobs)`);
          return report(jobs, { total: first.total, truncated: true });
        }
        take(parsePeopleStrongResponse(res.value, entry.name, origin));
      }
    }
    const capped = !probing && pages === maxPages && first.total > maxPages * PAGE_SIZE;
    if (capped) {
      console.warn(`⚠️ peoplestrong: ${entry.name} stopped at ${maxPages} pages of ${Math.ceil(first.total / PAGE_SIZE)} — raise max_pages on this entry for the full board`);
    }
    return report(jobs, { total: first.total, truncated: capped });
  },
};
