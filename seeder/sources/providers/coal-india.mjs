// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Coal India Limited (CIL) — Maharatna coal PSU under the Ministry of Coal, with its subsidiaries
// (BCCL, CCL, CMPDIL, ECL, MCL, NCL, SECL, WCL). One board covers all of them.
//
// Endpoint: https://www.coalindia.in/career-cil/jobs-coal-india/
// Robots.txt: 404 (Allowed).
// Structure: one <table> whose rows are <tr><td> with a notice <a href> (PDF on the CIL CDN, or a
// per-notice page on coalindia.in) and the title in <div style="margin-left:15px">.
// The listing has no posting or closing column. Dates come from the title text only
// ("dated 02.11.2026", "Dt. 21-02-2024", "Last date ... 25.03.2021"). The archive runs back to
// 2021 or earlier, so DEFAULT_MAX_NOTICES caps the list (newest rows come first).
//
// Undated rows (no full date in the title) are 121 of 176 in the fixture and are mostly old archive
// notices. They are kept only with a recency signal: the site's "new" badge
// (<img src=".../images/new.<hash>.gif">). A year alone ("GATE-2025") cannot be placed within
// the last 6 months, so it is not a signal. Dated rows follow isGovOpen as before.

import { createHash } from 'node:crypto';
import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const LIST_URL = 'https://www.coalindia.in/career-cil/jobs-coal-india/';
const DEFAULT_MAX_NOTICES = 50;
const COMPANY = 'Coal India Limited';

// Subsidiary code -> employer name, used when a notice names one.
const SUBSIDIARIES = [
  ['BCCL', 'Bharat Coking Coal Limited'],
  ['CCL', 'Central Coalfields Limited'],
  ['CMPDIL', 'Central Mine Planning & Design Institute Limited'],
  ['ECL', 'Eastern Coalfields Limited'],
  ['MCL', 'Mahanadi Coalfields Limited'],
  ['NCL', 'Northern Coalfields Limited'],
  ['SECL', 'South Eastern Coalfields Limited'],
  ['WCL', 'Western Coalfields Limited'],
];

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Results, shortlists, admit cards, interview calls, corrigenda and cancellations are not openings.
const NEW_BADGE_RE = /src="[^"]*\/images\/new\.[^"]*"/i;

const NON_OPENING_RE = /\b(?:results?|short-?list(?:ed)?|selected\s+candidates?|selection\s+list|list\s+of\s+(?:provisionally\s+)?(?:selected|qualified|shortlisted)|admit\s+cards?|answer\s+keys?|joining|corrigendum|cancell?ation|cancelled|withdrawn|withdrawal|notice\s+for\s+interview|interview\s+schedule|call\s+letters?)\b/i;

const DATE = String.raw`(\d{1,2}[-./]\d{1,2}[-./]\d{4})`;
const POSTED_RE = new RegExp(String.raw`\b(?:dated|dtd|dt|datet)\b\.?\s*:?\s*${DATE}`, 'i');
const CLOSING_RE = new RegExp(String.raw`\b(?:last\s+date|closing\s+date|last\s+day)\b[^\d]{0,120}?${DATE}`, 'i');

/**
 * Parses the CIL notice table. Exported for testing.
 * @param {string} html
 */
export function parseCoalIndiaNotices(html) {
  if (typeof html !== 'string' || !html) return [];
  const notices = [];
  const seen = new Set();

  for (const row of html.matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/g)) {
    const cell = row[1];
    const href = cell.match(/<a\s[^>]*href="([^"]+)"/i)?.[1];
    if (!href) continue;
    const title = clean(cell.match(/<div style="margin-left:15px">([\s\S]*?)(?:<span|<\/div>)/i)?.[1] ?? cell);
    if (!title || NON_OPENING_RE.test(title)) continue;

    let url;
    try {
      url = new URL(decodeEntities(href).trim(), LIST_URL);
    } catch {
      continue;
    }
    const host = url.hostname;
    if (url.protocol !== 'https:' || !['coalindia.in', 'cloudfront.net'].some((d) => host === d || host.endsWith(`.${d}`))) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    notices.push({
      title,
      url: url.href,
      isNew: NEW_BADGE_RE.test(cell),
      postedAt: parseIndianDate(title.match(POSTED_RE)?.[1]?.replace(/[./]/g, '-')),
      closingAt: parseIndianDate(title.match(CLOSING_RE)?.[1]?.replace(/[./]/g, '-')),
    });
  }
  return notices;
}

/** @type {Provider} */
export default {
  id: 'coal-india',

  detect(entry) {
    if (entry?.provider === 'coal-india' || entry?.provider === 'coal-india-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/coalindia\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Number(ctx?.now || entry?.now) || Date.now();

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    });

    const jobs = [];
    for (const notice of parseCoalIndiaNotices(html)) {
      if (jobs.length >= limit) break;
      // Undated rows need the "new" badge; without it the archive row is an old notice.
      const dated = notice.postedAt !== undefined || notice.closingAt !== undefined;
      if (!dated && !notice.isNew) continue;
      if (!isGovOpen({ postedAt: notice.postedAt, closingAt: notice.closingAt }, now)) continue;

      const subsidiary = SUBSIDIARIES.find(([code]) => new RegExp(String.raw`\b${code}\b`).test(notice.title));
      const employer = subsidiary ? subsidiary[1] : COMPANY;
      const city = findCity(notice.title);
      const descLines = [
        notice.title,
        `Organization: ${employer}${subsidiary ? ` (subsidiary of ${COMPANY})` : ''}`,
        notice.postedAt !== undefined && `Notice Date: ${formatDate(notice.postedAt)}`,
        notice.closingAt !== undefined && `Closing Date: ${formatDate(notice.closingAt)}`,
        `Official Notice: ${notice.url}`,
      ].filter(Boolean);

      jobs.push({
        id: `coal-india-${createHash('sha256').update(notice.url).digest('hex').slice(0, 16)}`,
        title: notice.title,
        url: notice.url,
        company: employer,
        location: city === 'India' ? 'India' : `${city}, India`,
        country_code: 'IN',
        postedAt: notice.postedAt,
        closingAt: notice.closingAt,
        description: descLines.join('\n'),
      });
    }
    return jobs;
  },
};
