// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Tanla Platforms provider — the Webflow CMS listing at
// tanla.com/careers/jobs-listing. Webflow renders the whole collection into
// the page (up to 100 cards; the site's "Load More" only hides rows
// client-side), so one GET returns every posting. Single company on a fixed
// host: reachable only by an explicit `provider: tanla`; no entry keys.
//
// A card carries title, location and the posting link (`/job-info/<slug>`).
// The description lives on the detail page only, so it is left for the JD
// fetcher.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const ORIGIN = 'https://www.tanla.com';
const LIST_URL = `${ORIGIN}/careers/jobs-listing`;
const WEBFLOW_ITEM_CAP = 100; // Webflow server-renders at most this many collection items

const text = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parse the listing page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseTanlaPage(html, company) {
  const page = String(html ?? '');
  if (!page.trim()) return [];
  const cards = page.split(/<div\b[^>]*\bclass="[^"]*\bw-dyn-item\b[^"]*"[^>]*>/).slice(1);
  if (cards.length === 0 && !/\bw-dyn-list\b|\bw-dyn-empty\b/.test(page)) {
    throw new Error('tanla: listing markup not found (no w-dyn-item cards and no w-dyn-list container)');
  }
  const jobs = [];
  for (const card of cards) {
    const title = card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/);
    const href = card.match(/<a\b[^>]*\bhref="(\/job-info\/[^"]*)"/);
    if (!title || !href || !text(title[1])) continue;
    let url;
    try { url = new URL(decodeEntities(href[1]), ORIGIN); } catch { continue; }
    if (url.origin !== ORIGIN || !url.pathname.startsWith('/job-info/')) continue;
    const loc = card.match(/<h5\b[^>]*>\s*Location\s*<\/h5>\s*<p\b[^>]*>([\s\S]*?)<\/p>/i);
    jobs.push({ title: text(title[1]), url: url.origin + url.pathname, company, location: loc ? text(loc[1]) : '' });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'tanla',

  detect(entry) {
    return entry?.provider === 'tanla' ? { url: LIST_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Tanla Platforms';
    const html = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error' });
    const seen = new Set();
    const jobs = parseTanlaPage(html, company).filter((j) => !seen.has(j.url) && seen.add(j.url));
    if (jobs.length >= WEBFLOW_ITEM_CAP) console.warn(`⚠️ tanla: ${jobs.length} cards is Webflow's per-page cap — the board may be longer than one page`);
    return jobs;
  },
};
