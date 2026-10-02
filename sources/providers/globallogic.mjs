// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// GlobalLogic provider — the server-rendered WordPress job list at
// www.globallogic.com/career-search-page/ (page 1), then
// /career-search-page/page/N/, 10 cards per page. Single company on a fixed
// host, so there is no URL to detect: reachable only by an explicit
// `provider: globallogic`.
//
// The site sits behind Imperva Incapsula, which answers a browser and refuses
// a bare HTTP client, so the entry needs `"transport": "browser"` with
// `careers_url` set to the list page. The module itself only uses ctx.
//
// Optional `max_pages` raises/lowers the page ceiling. The list carries no
// posted date and no description.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const HOST = 'www.globallogic.com';
const LIST_URL = `https://${HOST}/career-search-page/`;
const PAGE_SIZE = 10;
const DEFAULT_MAX_PAGES = 150; // 63 pages observed (625 jobs)
const MAX_PAGES_CAP = 400;
const INTER_PAGE_DELAY_MS = 200;
const TIMEOUT_MS = 30_000; // each page is ~240 KB of HTML

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

const pageUrl = (page) => (page === 1 ? LIST_URL : `${LIST_URL}page/${page}/`);

const text = (html) => decodeEntities(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Normalize one list page. Exported for tests.
 * @param {any} html
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseGlobalLogicPage(html, company) {
  if (typeof html !== 'string' || !html.trim()) return { jobs: [], total: null, rows: 0 };
  const cards = [...html.matchAll(/<a\b([^>]*\bclass="[^"]*\bjob_box\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)];
  // No cards and no result container: not the list page (e.g. a WAF challenge).
  if (cards.length === 0 && !/career_filter_result|career_open_roles_tag/.test(html)) {
    throw new Error(`globallogic: expected a.job_box cards inside div.career_filter_result, got "${text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? html.slice(0, 80))}"`);
  }
  const jobs = [];
  for (const [, attrs, inner] of cards) {
    const title = text(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i.exec(inner)?.[1] ?? '');
    const href = decodeEntities(/\bhref="([^"]*)"/i.exec(attrs)?.[1] ?? '');
    let url;
    try { url = new URL(href, LIST_URL); } catch { continue; }
    if (!title || url.protocol !== 'https:' || url.hostname !== HOST) continue;
    const location = [...inner.matchAll(/<span\b[^>]*\bclass="[^"]*\bjob_location\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)]
      .map(m => text(m[1]))
      .filter(Boolean)
      .join(', ');
    jobs.push({ title, url: url.href, company, location });
  }
  const total = /(\d[\d,]*)\s+Open positions/i.exec(html)?.[1];
  return { jobs, total: total ? Number(total.replace(/,/g, '')) : null, rows: cards.length };
}

/** @type {Provider} */
export default {
  id: 'globallogic',

  detect(entry) {
    return entry?.provider === 'globallogic' ? { url: LIST_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'GlobalLogic';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let html;
      try {
        html = await fetchTextWithRetry(ctx, pageUrl(page), { redirect: 'error', timeoutMs: TIMEOUT_MS });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ globallogic: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseGlobalLogicPage(html, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      // Past the last page the site answers 200 with no cards.
      if (parsed.rows === 0 || (parsed.total !== null && page * PAGE_SIZE >= parsed.total)) break;
      if (page === maxPages && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ globallogic: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
