// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// KPIT provider — the server-rendered listing on kpit.com/job-listing. With
// `?show_all=1` the page carries every opening as one HTML card (94 seen;
// without it only 6), so there is no pagination. Single company on a fixed
// host: reachable only by an explicit `provider: kpit`, no entry keys.
//
// Each card links to KPIT's own TalentOjo apply app
// (talentojo.kpit.com/tojo/app/job-apply/#/Career%20Portal/<id>); that link is
// the job URL. The list has no posted date and no description (only a skills
// line), and TalentOjo's per-job JSON also returns recruiter contact details,
// so it is deliberately not requested.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const LIST_URL = 'https://www.kpit.com/job-listing/?show_all=1';
const APPLY_URL = 'https://talentojo.kpit.com/tojo/app/job-apply/#/Career%20Portal/';
const MAX_CARDS = 5000; // own ceiling on one page's worth of cards

const text = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parse the listing page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseKpitListing(html, company) {
  const page = String(html ?? '');
  if (!page.trim()) return [];
  const cards = page.split(/class="[^"]*(?<![\w-])job-div(?![\w-])[^"]*"/).slice(1, MAX_CARDS + 1);
  if (cards.length === 0 && !page.includes('job-list-div')) {
    throw new Error('kpit: listing markup not found (no job-div cards and no job-list-div container)');
  }
  const jobs = [];
  const seen = new Set();
  for (const card of cards) {
    const title = card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/);
    // The posting id is the trailing number of the TalentOjo apply link; digits
    // only, so the rebuilt URL needs no further encoding.
    const id = card.match(/href="https:\/\/talentojo\.kpit\.com\/[^"]*?\/(\d+)"/);
    if (!title || !id || !text(title[1]) || seen.has(id[1])) continue;
    seen.add(id[1]);
    const location = card.match(/class="[^"]*job-loaction[^"]*"[^>]*>([\s\S]*?)<\/span>/); // (sic)
    jobs.push({
      title: text(title[1]),
      url: APPLY_URL + id[1],
      company,
      location: location ? text(location[1]).split(',').map(s => s.trim()).filter(Boolean).join(', ') : '',
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'kpit',

  detect(entry) {
    return entry?.provider === 'kpit' ? { url: LIST_URL } : null;
  },

  async fetch(entry, ctx) {
    // ~340 KB of HTML behind a CDN: give it longer than the 10 s default.
    const html = await fetchTextWithRetry(ctx, LIST_URL, { redirect: 'error', timeoutMs: 30_000 });
    return parseKpitListing(html, entry.name || 'KPIT');
  },
};
