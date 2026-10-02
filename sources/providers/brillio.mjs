// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Brillio provider — the server-rendered WordPress listing at
// careers.brillio.com/job-listing/. Ten postings per page as
// <div class="job-listing__item">; past the last page the site answers 200
// with zero cards, which ends the walk. Single company on a fixed host:
// reachable only by an explicit `provider: brillio`, no entry keys.
//
// `?paged=N` 301-redirects to /job-listing/page/N/, and redirects are refused
// here, so the canonical path form is requested directly. Each card links to
// /job-details?job-id=<n>; that link is the job URL. The list has no posted
// date, and its description is a truncated preview, so `description` is left
// for the JD fetcher. No per-job requests.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const BASE = 'https://careers.brillio.com/job-listing/';
const JOB_URL = 'https://careers.brillio.com/job-details?job-id=';
const MAX_PAGES = 60; // own ceiling (~600 jobs); the board has ~24 pages today
const MAX_CARDS = 200; // per page
const INTER_PAGE_DELAY_MS = 200;

const text = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

const pageUrl = (n) => (n === 1 ? BASE : `${BASE}page/${n}/`);

/**
 * Parse one listing page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseBrillioListing(html, company) {
  const page = String(html ?? '');
  if (!page.trim()) return [];
  const cards = page.split(/class="job-listing__item"/).slice(1, MAX_CARDS + 1);
  if (cards.length === 0 && !page.includes('job-listing__list')) {
    throw new Error('brillio: listing markup not found (no job-listing__item cards and no job-listing__list container)');
  }
  const jobs = [];
  for (const card of cards) {
    const title = card.match(/<h4\b[^>]*class="title"[^>]*>([\s\S]*?)<\/h4>/);
    // digits only, so the rebuilt URL needs no further encoding
    const id = card.match(/href="https:\/\/careers\.brillio\.com\/job-details\?job-id=(\d+)"/);
    if (!title || !id || !text(title[1])) continue;
    const location = card.match(/<p class="location">([\s\S]*?)<\/p>/);
    jobs.push({
      title: text(title[1]),
      url: JOB_URL + id[1],
      company,
      location: location ? text(location[1]).split(',').map(s => s.trim()).filter(Boolean).join(', ') : '',
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'brillio',

  detect(entry) {
    return entry?.provider === 'brillio' ? { url: BASE } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Brillio';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(MAX_PAGES, probing ? Number(ctx.maxPages) : Infinity);
    const jobs = [];
    const seen = new Set();
    for (let n = 1; n <= maxPages; n++) {
      if (n > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
      let html;
      try {
        html = await fetchTextWithRetry(ctx, pageUrl(n), { redirect: 'error', timeoutMs: 30_000 });
      } catch (err) {
        if (probing || n === 1) throw err;
        console.warn(`⚠️ brillio: page ${n} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }
      const fresh = parseBrillioListing(html, company).filter(j => !seen.has(j.url));
      if (fresh.length === 0) break; // empty page past the end (or a repeat)
      for (const j of fresh) { seen.add(j.url); jobs.push(j); }
      if (n === maxPages && !probing) console.warn(`⚠️ brillio: stopped at ${maxPages} pages`);
    }
    return jobs;
  },
};
