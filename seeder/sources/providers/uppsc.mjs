// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Uttar Pradesh Public Service Commission (UPPSC), Prayagraj.
//
// Listing: https://uppsc.up.nic.in/CandidatePages/Notifications.aspx
// Robots.txt: 404 (crawling allowed).
// Structure: static ASP.NET GridView (#ctl00_MainContent_GridView1), one row per advertisement.
//   "Online Application Form Filling Process Last Date" is the closing date.
//   "View Advertisement" links to ../OuterPages/View_Advertisement.aspx?ID=<n>&flag=E (the official notice).
// Not used: the homepage "Visible upto" dates, which are display dates, not closing dates.
// Extraction: one listing request per run, no PDF or detail pages. One job per advertisement.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';

const SITE = 'https://uppsc.up.nic.in';
const LIST_URL = `${SITE}/CandidatePages/Notifications.aspx`;
const DEFAULT_MAX_NOTICES = 50;
const ORGANIZATION = 'Uttar Pradesh Public Service Commission (UPPSC)';
const LOCATION = 'Prayagraj, Uttar Pradesh, India';

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// ASP.NET labels carry their field name in the `title` attribute of a <span>.
function spanByTitle(rowHtml, title) {
  const m = rowHtml.match(new RegExp(`<span\\b[^>]*\\btitle=["']${title}["'][^>]*>([\\s\\S]*?)<\\/span>`, 'i'));
  return m ? clean(m[1]) : '';
}

/**
 * Parses the UPPSC Notifications.aspx GridView into structured notices.
 * Exported for testing.
 * @param {string} html
 */
export function parseUppscNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const table = html.match(/<table\b[^>]*id=["']ctl00_MainContent_GridView1["'][^>]*>([\s\S]*?)<\/table>/i);
  if (!table) return [];

  const notices = [];
  const seen = new Set();

  for (const [, row] of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    // Header row and rows without an official notice link are skipped.
    const link = row.match(/href=["']([^"']*View_Advertisement\.aspx\?ID=\d+[^"']*)["']/i);
    if (!link) continue;

    let noticeUrl;
    try {
      noticeUrl = new URL(decodeEntities(link[1]).trim(), LIST_URL).href;
    } catch {
      continue;
    }
    if (seen.has(noticeUrl)) continue;
    seen.add(noticeUrl);

    const examName = spanByTitle(row, 'Examination Name') || spanByTitle(row, 'Examination Description');
    const advtNo = spanByTitle(row, 'Advertisement Number');
    const title = advtNo && examName ? `${examName} (Advt. No. ${advtNo})` : examName || advtNo;
    if (!title) continue;

    notices.push({
      title,
      examName,
      advtNo,
      mode: spanByTitle(row, 'Mode of Recruitment'),
      noticeUrl,
      postedAt: parseIndianDate(spanByTitle(row, 'Advertisement Date')),
      closingAt: parseIndianDate(spanByTitle(row, 'Online Application Form Filling Process Last Date')),
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'uppsc',

  detect(entry) {
    if (entry?.provider === 'uppsc' || entry?.provider === 'uppsc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/uppsc\.up\.nic\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Date.now();

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      redirect: 'error',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    const parsed = parseUppscNotices(html);
    const allNotices = entry?.all_notices === true;
    const filtered = allNotices ? parsed : parsed.filter((n) => isOpen(n, now));

    return filtered.slice(0, limit).map((notice) => {
      const descLines = [
        notice.title,
        `Organization: ${ORGANIZATION}`,
        notice.mode && `Mode of Recruitment: ${notice.mode}`,
        notice.advtNo && `Advt. No.: ${notice.advtNo}`,
        notice.postedAt !== undefined && `Advertisement Date: ${formatDate(notice.postedAt)}`,
        notice.closingAt !== undefined && `Application Closes: ${formatDate(notice.closingAt)}`,
        `Official Advertisement: ${notice.noticeUrl}`,
      ].filter(Boolean);

      return {
        title: notice.title,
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
