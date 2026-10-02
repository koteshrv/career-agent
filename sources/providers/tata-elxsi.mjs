// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Tata Elxsi provider — the server-rendered job list on
// tataelxsi.com/careers/job-openings (`?page=N`, 1-based, 8 cards per page; a
// page past the end is an HTTP 200 with no cards). Single company on a fixed
// host: reachable only by an explicit `provider: tata-elxsi`. The only entry
// key is the optional `max_pages`.
//
// A card carries title, location, posted date and the posting URL. The
// description lives on the detail page only, so it is left for the JD fetcher.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const ORIGIN = 'https://www.tataelxsi.com';
const LIST_PATH = '/careers/job-openings';
const DEFAULT_MAX_PAGES = 60; // 10 pages (78 jobs) seen live
const MAX_PAGES_CAP = 300;
const INTER_PAGE_DELAY_MS = 200;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

const text = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// "15 Sep 2026" — parsed as UTC so the result does not depend on the host zone.
function toEpochMs(value) {
  if (!value || !/^\d{1,2} [A-Za-z]{3,9} \d{4}$/.test(value)) return undefined;
  const parsed = Date.parse(`${value} UTC`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Parse one list page. Exported for tests.
 * @param {string} html
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseTataElxsiPage(html, company) {
  const page = String(html ?? '');
  if (!page.trim()) return [];
  // `jjbcdeo1` as a whole class token: the card. `jjbcdeo11` / `jjbcdeo12` are its halves.
  const cards = page.split(/class="(?:[^"]*\s)?jjbcdeo1(?:\s[^"]*)?"/).slice(1);
  if (cards.length === 0 && !page.includes('id="job_listing"')) {
    throw new Error('tata-elxsi: listing markup not found (no jjbcdeo1 cards and no #job_listing container)');
  }
  const jobs = [];
  for (const card of cards) {
    const title = card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/);
    const link = card.match(/<a\b[^>]*\bjknmre\b[^>]*>/);
    const href = link?.[0].match(/href="([^"]*)"/);
    if (!title || !href || !text(title[1])) continue;
    let url;
    try { url = new URL(decodeEntities(href[1]), ORIGIN); } catch { continue; }
    if (url.origin !== ORIGIN || !url.pathname.startsWith(`${LIST_PATH}/`)) continue;
    const [info, date] = card.split(/class="[^"]*jjbcdeo12[^"]*"/);
    // "<location> | <experience> | <qualifications> | <title>"
    const meta = info.match(/<p\b[^>]*>([\s\S]*?)<\/p>/);
    const posted = date?.match(/<p\b[^>]*>([\s\S]*?)<\/p>/);
    jobs.push({
      title: text(title[1]),
      url: url.origin + url.pathname,
      company,
      location: meta ? text(meta[1].split('|')[0]) : '',
      postedAt: toEpochMs(posted ? text(posted[1]) : ''),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'tata-elxsi',

  detect(entry) {
    return entry?.provider === 'tata-elxsi' ? { url: ORIGIN + LIST_PATH } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Tata Elxsi';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let reachedEnd = false;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let html;
      try {
        html = await fetchTextWithRetry(ctx, `${ORIGIN}${LIST_PATH}?page=${page}`, { redirect: 'error' });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ tata-elxsi: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      // No new posting = past the last page (empty, or the last page served again).
      const before = jobs.length;
      for (const job of parseTataElxsiPage(html, company)) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }
      if (jobs.length === before) { reachedEnd = true; break; }
    }

    if (!reachedEnd && !probing) console.warn(`⚠️ tata-elxsi: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
