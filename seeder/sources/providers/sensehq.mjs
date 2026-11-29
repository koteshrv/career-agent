// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Sense (Sense TRM, formerly Skillate) provider — the hosted career site at
// `https://<tenant>.sensehq.com/careers`. Multi-tenant: the tenant is the
// subdomain of `careers_url`, auto-detected on `*.sensehq.com`.
//
// The board is a Next.js page; the jobs are in its `__NEXT_DATA__`
// (`props.pageProps.jobsData.{rows,count}`), 10 rows per page, `?page=N`
// 0-based. The same JSON exists under `/_next/data/<buildId>/`, but the build
// id changes on every Sense deploy, so the HTML is the stable route.
//
// The list rows carry the full JD (`description_external`) for free.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { extractNextData } from './join.mjs';

const HOST_RE = /^([a-z0-9][a-z0-9-]*)\.sensehq\.com$/;
const DEFAULT_MAX_PAGES = 100; // 10 rows a page -> 1,000 jobs
const MAX_PAGES_CAP = 300;
const INTER_PAGE_DELAY_MS = 200;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/**
 * Tenant subdomain of an https `<tenant>.sensehq.com` URL, else null. This is
 * the host allowlist: every request URL is rebuilt from the returned tenant.
 * @param {unknown} url
 * @returns {string | null}
 */
export function extractTenant(url) {
  if (typeof url !== 'string') return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:') return null;
  const tenant = HOST_RE.exec(parsed.hostname.toLowerCase())?.[1];
  return tenant && tenant !== 'www' ? tenant : null; // www is the vendor's marketing site
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatLocation(row) {
  if (typeof row?.location === 'string' && row.location.trim()) return row.location.trim();
  const o = row?.office;
  return [o?.city, o?.state, o?.country].filter(Boolean).join(', ') || (typeof o?.name === 'string' ? o.name : '');
}

/**
 * Normalize one board page. Exported for tests.
 * @param {unknown} html
 * @param {string} tenant
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseSensePage(html, tenant, company) {
  if (!html) return { jobs: [], total: null, rows: 0 };
  const pageProps = extractNextData(html)?.props?.pageProps;
  if (!pageProps || typeof pageProps !== 'object') throw new Error('sensehq: __NEXT_DATA__ pageProps not found in page');
  if (!('jobsData' in pageProps)) {
    throw new Error(`sensehq: expected pageProps.jobsData, got keys [${Object.keys(pageProps).join(', ')}]`);
  }
  const data = pageProps.jobsData;
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const jobs = [];
  for (const row of rows) {
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    if (!title || row?.id == null || row.id === '') continue;
    const seg = safeEncodeURIComponent(row.id);
    if (seg === null) continue;
    const job = {
      title,
      url: `https://${tenant}.sensehq.com/careers/jobs/${seg}`,
      company,
      location: formatLocation(row),
      postedAt: toEpochMs(row.created_on),
    };
    const description = htmlToText(row.description_external);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof data?.count === 'number' ? data.count : null, rows: rows.length };
}

/** @type {Provider} */
export default {
  id: 'sensehq',

  detect(entry) {
    const tenant = extractTenant(entry?.careers_url);
    return tenant ? { url: `https://${tenant}.sensehq.com/careers` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = extractTenant(entry?.careers_url);
    if (!tenant) throw new Error('sensehq: careers_url must be https://<tenant>.sensehq.com/careers');
    const baseUrl = `https://${tenant}.sensehq.com/careers`;
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let rowsSeen = 0;
    let truncated = false;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let html;
      try {
        html = await fetchTextWithRetry(ctx, `${baseUrl}?page=${page}`, { redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ sensehq: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseSensePage(html, tenant, entry.name);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      rowsSeen += parsed.rows;
      if (parsed.rows === 0 || (parsed.total !== null && rowsSeen >= parsed.total)) break;
      if (page === maxPages - 1 && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ sensehq: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
