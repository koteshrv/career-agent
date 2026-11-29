// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Tamil Nadu Public Service Commission (TNPSC) — Government of Tamil Nadu
// Constitutional recruiting body for civil and technical services in Tamil Nadu.
//
// Endpoint: https://www.tnpsc.gov.in/English/Notification.aspx
// Robots.txt: 404 (Allowed).
// Terms & Open Data: Explicit Open Data Policy at https://www.tnpsc.gov.in/English/OpenDataPolicy.aspx
// Structure: Server-rendered HTML table (#noti_table) containing:
//   - S No.
//   - Notification Number (e.g. 18/2024)
//   - Name of Post / Exam with direct links to official notification PDF in ../Document/english/*.pdf
//   - Online Registration From & To dates (DD/MM/YYYY)
//   - Date of Examination
// Extraction: Direct PDF links, text extraction via pdftotext, cached by URL SHA256.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://www.tnpsc.gov.in';
const LIST_URL = `${SITE}/English/Notification.aspx`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parses the TNPSC notifications table into structured notice items.
 * Exported for testing.
 * @param {string} html
 */
export function parseTnpscTable(html) {
  if (!html || typeof html !== 'string') return [];
  const tableMatch = html.match(/<table\b[^>]*id=["']noti_table["'][^>]*>([\s\S]*?)<\/table>/i) ||
                     html.match(/<table\b[^>]*class=["'][^"']*table[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return [];

  const tbody = tableMatch[1].match(/<tbody>([\s\S]*?)<\/tbody>/i)?.[1] || tableMatch[1];
  const rows = [...tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const notices = [];
  const seen = new Set();

  for (const row of rows) {
    const tds = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 5) continue;

    const sNo = clean(tds[0]);
    const notiNo = clean(tds[1]);
    const postCol = tds[2] || '';
    const fromDateStr = clean(tds[3]);
    const toDateStr = clean(tds[4]);
    const examDate = tds[5] ? clean(tds[5]) : '';

    const links = [...postCol.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
    // Look for PDF link
    const pdfLink = links.find((l) => /\.pdf/i.test(l[1])) || links[0];
    if (!pdfLink) continue;

    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(pdfLink[1]).trim(), LIST_URL).href;
    } catch {
      continue;
    }

    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    // Title is the text of the main notification link
    let title = clean(pdfLink[2]);
    if (!title || /^(?:click\s*here|download|pdf|view)$/i.test(title)) {
      // Fallback: entire postCol text up to APPLY ONLINE
      title = clean(postCol.split(/APPLY ONLINE/i)[0]);
    }
    // Clean trailing punctuation or addenda markers
    title = title.replace(/\s*ADDENDUM.*$/i, '').trim();

    // Check for optional apply online link
    const applyLink = links.find((l) => /apply\s*online/i.test(l[2]));
    let applyUrl = null;
    if (applyLink) {
      try {
        applyUrl = new URL(decodeEntities(applyLink[1]).trim(), LIST_URL).href;
      } catch {}
    }

    const postedAt = parseIndianDate(fromDateStr);
    const closingAt = parseIndianDate(toDateStr);
    const postsCount = extractPostsCount(title);

    notices.push({
      sNo,
      notiNo,
      title,
      pdfUrl,
      applyUrl,
      postedAt,
      closingAt,
      examDate,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'tnpsc',

  detect(entry) {
    if (entry?.provider === 'tnpsc' || entry?.provider === 'tnpsc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/tnpsc\.gov\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Date.now();

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
      },
    });

    const parsed = parseTnpscTable(html);
    const openOnly = entry?.all_notices !== true;
    const filtered = openOnly ? parsed.filter((n) => isOpen(n, now)) : parsed;
    const sliced = filtered.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      let postsCount = notice.postsCount;
      let closingAt = notice.closingAt;
      let pdfText = '';

      if (notice.pdfUrl) {
        const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
          title: notice.title,
        });
        pdfText = extraction.text;
        if (!postsCount && extraction.postsCount) postsCount = extraction.postsCount;
        if (!closingAt && extraction.deadline) closingAt = extraction.deadline;
      }

      const descLines = [
        notice.notiNo ? `${notice.title} (Notification No. ${notice.notiNo})` : notice.title,
        'Organization: Tamil Nadu Public Service Commission (TNPSC)',
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Registration Starts: ${formatDate(notice.postedAt)}`,
        closingAt !== undefined && `Registration Closes: ${formatDate(closingAt)}`,
        notice.examDate && `Date of Examination: ${notice.examDate}`,
        notice.applyUrl && `Apply Online: ${notice.applyUrl}`,
        notice.pdfUrl && `Official Notification PDF: ${notice.pdfUrl}`,
        pdfText && `\nNotification Details:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      const title = postsCount
        ? `${notice.title} (${notice.notiNo ? `Notification No. ${notice.notiNo}, ` : ''}${postsCount} posts)`
        : notice.notiNo
          ? `${notice.title} (Notification No. ${notice.notiNo})`
          : notice.title;

      jobs.push({
        title,
        url: notice.pdfUrl || `${LIST_URL}#${encodeURIComponent(notice.notiNo || notice.sNo)}`,
        company: 'Tamil Nadu Public Service Commission (TNPSC)',
        location: 'Tamil Nadu, India',
        country_code: 'IN',
        postedAt: notice.postedAt,
        closingAt,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
