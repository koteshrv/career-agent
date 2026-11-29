// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Power Grid Corporation of India Limited (POWERGRID) - Maharatna central PSU.
// Listing: https://www.powergrid.in/en/job-opportunities1 (Drupal table, one row per notice).
// Columns: Sr.No | Title (link to /en/job-opportunities/<slug>) | Application Window
//   (two <time> values "DD-MM-YYYY", or the word "Closed" with no dates).
// Transport: the listing only renders in a browser. Set "transport": "browser" on the
//   entry; bridge.mjs then runs the request inside a Chromium page (providers/_browser.mjs).
// Metadata and links only: the notice PDFs and the detail text are never fetched or stored.
//   The apply link on careers.powergrid.in is a login portal and is never used.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';

const SITE = 'https://www.powergrid.in';
const LIST_URL = `${SITE}/en/job-opportunities1`;
const COMPANY = 'Power Grid Corporation of India Limited (POWERGRID)';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parses the POWERGRID job-opportunities table. Exported for testing.
 * A row without a two-date window ("Closed") gets no closingAt, so isOpen drops it.
 * Duplicate notice URLs are kept once.
 * @param {string} html
 */
export function parsePowergridNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const table = html.match(/<table\b[^>]*responsiveTable[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) return [];
  const body = table.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? '';
  const notices = [];
  const seen = new Set();

  for (const [, row] of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const titleCell = row.match(/<td\b[^>]*views-field-title[^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? '';
    const windowCell = row.match(/<td\b[^>]*views-field-nothing[^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? '';
    const link = titleCell.match(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    const title = clean(link?.[2]);
    if (!link || !title) continue;

    let url;
    try {
      url = new URL(decodeEntities(link[1]).trim(), SITE);
    } catch {
      continue;
    }
    if (url.origin !== SITE) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    const [opens, closes] = [...windowCell.matchAll(/<time\b[^>]*>([\s\S]*?)<\/time>/gi)].map((m) => clean(m[1]));
    const advt = title.match(/Advt\.?\s*No\.?\s*([A-Z0-9][A-Z0-9/.-]*)/i)?.[1];

    notices.push({
      title,
      url: url.href,
      advt,
      postedAt: opens ? parseIndianDate(opens) : undefined,
      closingAt: closes ? parseIndianDate(closes) : undefined,
    });
  }

  return notices;
}

/** @param {ReturnType<typeof parsePowergridNotices>[number]} n */
function toJob(n) {
  const description = [
    n.title,
    `Organization: ${COMPANY}`,
    n.advt && `Advt. No.: ${n.advt}`,
    n.postedAt !== undefined && `Application Window Opens: ${formatDate(n.postedAt)}`,
    n.closingAt !== undefined && `Application Window Closes: ${formatDate(n.closingAt)}`,
    `Official Notice: ${n.url}`,
  ].filter(Boolean).join('\n');

  return {
    title: n.title,
    url: n.url,
    company: COMPANY,
    location: 'India',
    country_code: 'IN',
    postedAt: n.postedAt,
    closingAt: n.closingAt,
    description,
  };
}

/** @type {Provider} */
export default {
  id: 'powergrid',

  detect(entry) {
    if (entry?.provider === 'powergrid') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/^https:\/\/(?:www\.)?powergrid\.in\b/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    if (ctx?.transport !== 'browser') {
      throw new Error('powergrid: the listing renders only in a browser; set "transport": "browser" on the entry');
    }
    const maxNotices = Number(entry?.max_notices || DEFAULT_MAX_NOTICES);
    const now = Number(entry?.now || ctx?.now || Date.now());

    const html = await fetchTextWithRetry(ctx, LIST_URL, { timeoutMs: 30_000 });

    return parsePowergridNotices(html)
      .filter((n) => isOpen(n, now))
      .slice(0, maxNotices)
      .map(toJob);
  },
};
