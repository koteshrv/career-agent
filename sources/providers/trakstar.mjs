// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Trakstar Hire provider (formerly Recruiterbox) — the server-rendered careers
// list every tenant gets at `https://<tenant>.hire.trakstar.com` (GET, no
// cookies, no auth). One module for all tenants; the tenant is the subdomain of
// `careers_url`, auto-detected on `*.hire.trakstar.com`.
//
// `?limit=100&p=N` pages the list; the page's own script block carries
// `next_page_url` and `total_results`. The list has no posted date and no
// description (both live on the per-job pages, which are deliberately not
// requested).

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const MAX_CARDS_PER_PAGE = 1000; // own ceiling on one page's worth of cards
const INTER_PAGE_DELAY_MS = 200;
const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CARD_MARK = /js-careers-page-job-list-item"/;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** `https://<tenant>.hire.trakstar.com` from careers_url, or null. Only that host shape is ever requested. */
export function resolveOrigin(entry) {
  try {
    const u = new URL(entry?.careers_url);
    if (u.protocol !== 'https:' || u.port) return null;
    const m = /^([a-z0-9-]+)\.hire\.trakstar\.com$/.exec(u.hostname.toLowerCase());
    if (!m || !TENANT_RE.test(m[1]) || m[1] === 'www') return null;
    return `https://${m[1]}.hire.trakstar.com`;
  } catch {
    return null;
  }
}

const text = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parse one list page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @param {string} origin
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, hasNext: boolean, rows: number }}
 */
export function parseTrakstarListing(html, company, origin) {
  const page = String(html ?? '');
  if (!page.trim()) return { jobs: [], total: null, hasNext: false, rows: 0 };
  const cards = page.split(CARD_MARK).slice(1, MAX_CARDS_PER_PAGE + 1);
  const totalMatch = /total_results:\s*'?(\d+)'?/.exec(page);
  const total = totalMatch ? Number(totalMatch[1]) : null;
  // `next_page_url: null` on the last page, a quoted path otherwise.
  const next = /next_page_url:\s*([^,\s}]+)/.exec(page);
  const hasNext = !!next && next[1] !== 'null';
  if (cards.length === 0 && total === null && !/js-job-list|careers-page/.test(page)) {
    throw new Error('trakstar: listing markup not found (no job cards and no total_results)');
  }
  const jobs = [];
  const seen = new Set();
  for (const card of cards) {
    const id = /data-href="\/jobs\/([A-Za-z0-9_-]+)\/?"/.exec(card);
    const title = /<h3\b[^>]*js-job-list-opening-name[^>]*>([\s\S]*?)<\/h3>/.exec(card);
    if (!id || !title || !text(title[1])) continue;
    const safe = safeEncodeURIComponent(id[1]);
    if (safe === null || seen.has(safe)) continue;
    seen.add(safe);
    const loc = /js-job-list-opening-loc[^>]*>([\s\S]*?)<\/div>/.exec(card);
    jobs.push({
      title: text(title[1]),
      url: `${origin}/jobs/${safe}/`,
      company,
      location: loc ? text(loc[1]).replace(/\s+,/g, ',') : '',
    });
  }
  return { jobs, total, hasNext, rows: cards.length };
}

/** @type {Provider} */
export default {
  id: 'trakstar',

  detect(entry) {
    const origin = resolveOrigin(entry);
    return origin ? { url: `${origin}/` } : null;
  },

  async fetch(entry, ctx) {
    const origin = resolveOrigin(entry);
    if (!origin) throw new Error(`trakstar: cannot derive the tenant for ${entry.name} — careers_url must be https://<tenant>.hire.trakstar.com`);
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    for (let p = 1; p <= maxPages; p++) {
      if (p > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = `${origin}/?limit=${PAGE_SIZE}${p > 1 ? `&p=${p}` : ''}`;
      let html;
      try {
        html = await fetchTextWithRetry(ctx, url, { headers: { accept: 'text/html' }, redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || p === 1) throw err;
        console.warn(`⚠️ trakstar: ${entry.name} page ${p} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      const parsed = parseTrakstarListing(html, entry.name, origin);
      let added = 0;
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
        added++;
      }
      if (parsed.rows === 0 || added === 0 || !parsed.hasNext) break;
      if (p === maxPages && !probing) console.warn(`⚠️ trakstar: ${entry.name} stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    }
    return jobs;
  },
};
