// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Council of Scientific & Industrial Research (CSIR) — Government of India
// Premier central R&D organization operating 37 national laboratories across India.
//
// Endpoint: https://www.csir.res.in/en/career-opportunities/recruitment
// Robots.txt: 200 (Clean Drupal robots.txt, recruitment explicitly allowed).
// Structure: Server-rendered HTML table with Sl No, Title, Advertisement No, Last Date,
// Details link, and Download PDF link.
// Extraction: Digital PDF notices downloaded, text extracted via pdftotext, cached by URL hash.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://www.csir.res.in';
const LIST_URL = `${SITE}/en/career-opportunities/recruitment`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Parses the CSIR recruitment table.
 * Exported for testing.
 * @param {string} html
 */
export function parseCsirTable(html) {
  if (!html || typeof html !== 'string') return [];
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)];
  if (!tables.length) return [];

  const rows = [...tables[0][1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const notices = [];
  const seen = new Set();

  for (let i = 1; i < rows.length; i++) {
    const tds = [...rows[i][1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 5) continue;

    const title = clean(tds[1]);
    const advtNo = clean(tds[2]);
    const lastDateStr = clean(tds[3]);

    // PDF download link in column 5 (Downloads)
    const downloadCell = tds[5] || tds[4] || '';
    const linkMatch = downloadCell.match(/href="([^"]+\.pdf[^"]*)"/i) || tds[1].match(/href="([^"]+\.pdf[^"]*)"/i);
    if (!title || !linkMatch) continue;

    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(linkMatch[1]).trim(), SITE).href;
    } catch {
      continue;
    }

    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    const closingAt = parseIndianDate(lastDateStr);
    const postsCount = extractPostsCount(title);

    notices.push({
      title,
      advtNo,
      pdfUrl,
      closingAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'csir-notices',

  detect(entry) {
    if (entry?.provider === 'csir-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/csir\.res\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Date.now();

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
    });

    const parsed = parseCsirTable(html);
    // Keep open notices (or those without past deadline)
    const openNotices = parsed.filter((n) => n.closingAt === undefined || isOpen(n, now));
    const sliced = (openNotices.length ? openNotices : parsed).slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
        title: notice.title,
      });

      const postsCount = notice.postsCount || extraction.postsCount;
      const closingAt = notice.closingAt || extraction.deadline;

      const descLines = [
        notice.title,
        'Organization: Council of Scientific & Industrial Research (CSIR)',
        notice.advtNo && `Advt. No.: ${notice.advtNo}`,
        postsCount !== undefined && `Posts: ${postsCount}`,
        closingAt !== undefined && `Last Date: ${formatDate(closingAt)}`,
        `Official Notification PDF: ${notice.pdfUrl}`,
        extraction.text && `\nNotice Text:\n${extraction.text.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title: postsCount
          ? `${notice.title} (${notice.advtNo ? `${notice.advtNo}, ` : ''}${postsCount} posts)`
          : notice.advtNo
            ? `${notice.title} (${notice.advtNo})`
            : notice.title,
        url: notice.pdfUrl,
        company: 'Council of Scientific & Industrial Research (CSIR)',
        location: 'India',
        closingAt,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
