// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Kerala Public Service Commission (KPSC), Thiruvananthapuram.
//
// Listing: https://www.keralapsc.gov.in/notifications (Drupal views table, newest first)
// Robots.txt: /notifications is not disallowed (only /core/, /profiles/, /admin/, /search/, /user/*).
// Structure: <table class="cols-3"> with one row per Extra Ordinary Gazette:
//   - Title: "EXTRA ORDINARY GAZETTE DATE dd/mm/yyyy", linking to the gazette node page (the official notice)
//   - Category Number: the CAT.NO range of posts published in that gazette
//   - Last date: closing date, dd-mm-yyyy
// Extraction: listing pages only, no PDF download. One job per gazette: the category range does not
// name the posts, so a single row is one notice. Pages are fetched 2s apart, stopping at the first
// page with no live row, capped at MAX_PAGES.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://www.keralapsc.gov.in';
const LIST_URL = `${SITE}/notifications`;
const ORGANIZATION = 'Kerala Public Service Commission (KPSC)';
const LOCATION = 'Thiruvananthapuram, Kerala, India';
const DEFAULT_MAX_NOTICES = 50;
const MAX_PAGES = 3; // page ceiling per run, independent of what the site reports
const INTER_PAGE_DELAY_MS = 2_000;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parses one Kerala PSC notifications page into structured notices.
 * Exported for testing.
 * @param {string} html
 */
export function parseKeralaPscNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const table = html.match(/<table\b[^>]*class=["'][^"']*\bcols-3\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
  if (!table) return [];

  const notices = [];
  const seen = new Set();

  for (const [, row] of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (cells.length < 3) continue; // header row uses <th>

    const link = cells[0].match(/<a\b[^>]*href=["']([^"']+)["']/i);
    if (!link) continue;

    let noticeUrl;
    try {
      noticeUrl = new URL(decodeEntities(link[1]).trim(), SITE).href;
    } catch {
      continue;
    }
    if (new URL(noticeUrl).hostname !== 'www.keralapsc.gov.in') continue;
    if (seen.has(noticeUrl)) continue;
    seen.add(noticeUrl);

    const gazetteTitle = clean(cells[0]);
    if (!gazetteTitle) continue;
    const categories = clean(cells[1]).replace(/CAT\.?\s*NO\.?\s*:?\s*/gi, '').replace(/\bTO\b/g, 'to');

    const gazetteDate = gazetteTitle.match(/\d{2}\/\d{2}\/\d{4}/)?.[0];

    notices.push({
      title: gazetteTitle,
      categories,
      noticeUrl,
      postedAt: gazetteDate ? parseIndianDate(gazetteDate) : undefined,
      closingAt: parseIndianDate(clean(cells[2])),
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'keralapsc',

  detect(entry) {
    if (entry?.provider === 'keralapsc' || entry?.provider === 'keralapsc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/keralapsc\.gov\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const pagesToFetch = probing ? 1 : MAX_PAGES;
    const allNotices = entry?.all_notices === true;
    const now = Date.now();

    const collected = [];
    const seen = new Set();

    for (let page = 0; page < pagesToFetch; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const url = page === 0 ? LIST_URL : `${LIST_URL}?page=${page}`;
      const html = await fetchTextWithRetry(ctx, url, {
        timeoutMs: 30_000,
        redirect: 'error',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });

      const parsed = parseKeralaPscNotices(html);
      const live = allNotices ? parsed : parsed.filter((n) => isOpen(n, now));
      // The listing runs newest first, so a page with no live row means later pages are older still.
      if (!parsed.length || !live.length) break;
      for (const notice of live) {
        if (seen.has(notice.noticeUrl)) continue;
        seen.add(notice.noticeUrl);
        collected.push(notice);
      }
      if (page === pagesToFetch - 1 && !probing) {
        console.warn(`keralapsc: open gazettes reach the last page fetched (${pagesToFetch}); older open notices may be missing`);
      }
    }

    return collected.slice(0, limit).map((notice) => {
      const title = `${notice.title.replace(/\bTO\b/g, 'to')}${notice.categories ? ` (Cat. Nos. ${notice.categories})` : ''}`;
      const descLines = [
        title,
        `Organization: ${ORGANIZATION}`,
        notice.categories && `Category Numbers: ${notice.categories}`,
        notice.postedAt !== undefined && `Gazette Date: ${formatDate(notice.postedAt)}`,
        notice.closingAt !== undefined && `Last Date to Apply: ${formatDate(notice.closingAt)}`,
        `Official Notification: ${notice.noticeUrl}`,
      ].filter(Boolean);

      return {
        title,
        url: notice.noticeUrl,
        company: ORGANIZATION,
        location: LOCATION,
        country_code: 'IN',
        postedAt: notice.postedAt,
        closingAt: notice.closingAt,
        description: descLines.join('\n'),
      };
    });
  },
};
