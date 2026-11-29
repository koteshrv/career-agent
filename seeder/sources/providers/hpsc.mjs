// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Haryana Public Service Commission (HPSC) — state recruitment commission for Haryana.
//
// Listing: https://hpsc.gov.in/en-us/Instructions (the advertisement table: Date | Advertisements | Link for Applying | Instructions).
// Robots.txt: `User-agent: *` disallows /Portals/, and the advertisement PDFs live under /Portals/0/.
// So this provider reads ONLY the listing page. Notice links are recorded as URLs and are never
// requested. Nothing in this module may fetch a /Portals/ path.
// Structure: <table> rows; the first cell is the date (dd.mm.yyyy); the notice is the first <a> in the row.
// Every row has the same shape. The Instructions cell marks closed ones: "Advertisement Closed", or
// "Withdrawn the requisition" (advertisement withdrawn). Those rows are dropped, and so are corrigenda,
// results, interview/screening schedules, admit cards, answer keys, selection lists, cancellations and
// withdrawals. Other announcements (bifurcation, pay scale, appendix, online-portal notices) are kept.
// The listing has no closing date, so expiry is the posted-date rule in _gov-expiry.mjs (open while
// listed, capped at 6 months from the posted date).

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://hpsc.gov.in';
const LIST_URL = `${SITE}/en-us/Instructions`;
const COMPANY = 'Haryana Public Service Commission (HPSC)';
const LOCATION = 'Haryana, India';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Corrigenda, withdrawals, results, admit cards, answer keys, schedules and selection notices are not openings.
const NON_OPENING_RE = /\b(?:corrigendum|withdrawn?|withdrawal|results?|admit\s+cards?|answer\s+keys?|schedule|selected|short-?list(?:ed)?|cancell?ation|interview)\b/i;
// Instructions-cell markers: the advertisement is closed or was withdrawn.
const CLOSED_RE = /advertisement\s+closed|withdrawn\s+the\s+requisition|requisition\s+withdrawn/i;

/**
 * Parses the HPSC advertisement table. Exported for testing.
 * @param {string} html
 */
export function parseHpscNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const notices = [];
  const seen = new Set();

  for (const tableMatch of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    for (const row of tableMatch[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1]);
      if (cells.length < 2) continue;
      const postedAt = parseIndianDate(clean(cells[0]));
      if (postedAt === undefined) continue; // header row, or no date

      const rowHtml = row[1];
      if (CLOSED_RE.test(clean(rowHtml))) continue;

      const anchor = rowHtml.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!anchor) continue;
      const title = clean(anchor[2]);
      if (!title || NON_OPENING_RE.test(title)) continue;

      let url;
      try {
        url = new URL(decodeEntities(anchor[1]).trim(), SITE);
      } catch {
        continue;
      }
      if (url.protocol !== 'https:' || url.hostname !== 'hpsc.gov.in') continue;
      if (seen.has(url.href)) continue;
      seen.add(url.href);

      notices.push({ title, url: url.href, postedAt });
    }
  }
  return notices;
}

/** @type {Provider} */
export default {
  id: 'hpsc',

  detect(entry) {
    if (entry?.provider === 'hpsc' || entry?.provider === 'hpsc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/hpsc\.gov\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Number(ctx?.now || entry?.now) || Date.now();

    // The only request this provider makes. Notice PDFs (/Portals/) are linked, never fetched.
    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    });

    const jobs = [];
    for (const notice of parseHpscNotices(html)) {
      if (jobs.length >= limit) break;
      if (!isGovOpen({ postedAt: notice.postedAt }, now)) continue;

      const descLines = [
        notice.title,
        `Organization: ${COMPANY}`,
        `Notice Date: ${formatDate(notice.postedAt)}`,
        `Official Advertisement: ${notice.url}`,
      ];

      jobs.push({
        id: `hpsc-${createHash('sha256').update(notice.url).digest('hex').slice(0, 16)}`,
        title: notice.title,
        url: notice.url,
        company: COMPANY,
        location: LOCATION,
        country_code: 'IN',
        postedAt: notice.postedAt,
        description: descLines.join('\n'),
      });
    }
    return jobs;
  },
};
