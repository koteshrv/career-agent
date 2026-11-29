// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Institute of Banking Personnel Selection (IBPS)
// Autonomous body conducting common recruitment processes (CRP) for Public Sector Banks
// across India: Probationary Officers (PO), Specialist Officers (SO), Clerks, and RRBs.
//
// Endpoint: https://www.ibps.in/crp-updates/
// Robots.txt: 404 (Allowed).
// Structure: CRP update notifications linking to official detailed notification PDFs
// in /wp-content/uploads/*.pdf.
// Extraction: Text extracted via pdftotext, cached by URL hash with 15 MB size cap.

import https from 'node:https';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://www.ibps.in';
const LIST_URL = `${SITE}/crp-updates/`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Downloads HTML using TLSv1.2 to avoid OpenSSL session-ticket renegotiation errors on nginx.
 * @param {string} url
 * @returns {Promise<string>}
 */
export function fetchIbpsHtml(url) {
  return new Promise((resolve, reject) => {
    https.get(
      url,
      {
        maxVersion: 'TLSv1.2',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        timeout: 30_000,
      },
      (res) => {
        if (res.statusCode && [301, 302, 307].includes(res.statusCode) && res.headers.location) {
          const next = new URL(res.headers.location, url).href;
          return resolve(fetchIbpsHtml(next));
        }
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          return reject(new Error(`IBPS HTTP ${res.statusCode}`));
        }
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve(data));
      }
    ).on('error', reject);
  });
}

/**
 * Parses IBPS notifications list into structured notice objects.
 * Exported for testing.
 * @param {string} html
 */
export function parseIbpsNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();

  // Pattern: <a href="...pdf">...</a>
  const matches = [...html.matchAll(/<a\b[^>]*\bhref="([^"]+\.pdf[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)];

  for (const [, href, rawText] of matches) {
    const fullText = clean(rawText);
    if (!href || !fullText) continue;

    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(href).trim(), SITE).href;
    } catch {
      continue;
    }

    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    // Skip notices that are not recruitment notifications (e.g. advisory, SOP, fraud alert)
    if (/fraudulent|advisory|standard operating procedure|sop/i.test(fullText)) continue;

    // Date prefix: e.g. "01 Jul 26 Notification for Common Recruitment..."
    let dateStr;
    let title = fullText;
    const dateMatch = fullText.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})\s+(.+)$/);
    if (dateMatch) {
      const year = dateMatch[3].length === 2 ? `20${dateMatch[3]}` : dateMatch[3];
      dateStr = `${dateMatch[1]} ${dateMatch[2]} ${year}`;
      title = dateMatch[4];
    }

    const postedAt = dateStr ? parseIndianDate(dateStr) : undefined;
    const postsCount = extractPostsCount(title);

    notices.push({
      title,
      pdfUrl,
      postedAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'ibps-notices',

  detect(entry) {
    if (entry?.provider === 'ibps-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/ibps\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;

    let html;
    if (typeof ctx?.fetchText === 'function') {
      try {
        html = await ctx.fetchText(LIST_URL, { headers: { 'User-Agent': DEFAULT_USER_AGENT } });
      } catch {
        html = await fetchIbpsHtml(LIST_URL);
      }
    } else {
      html = await fetchIbpsHtml(LIST_URL);
    }

    const parsed = parseIbpsNotices(html);
    const sliced = parsed.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
        title: notice.title,
      });

      const postsCount = notice.postsCount || extraction.postsCount;
      const closingAt = extraction.deadline;

      const descLines = [
        notice.title,
        'Organization: Institute of Banking Personnel Selection (IBPS)',
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Notification Date: ${formatDate(notice.postedAt)}`,
        closingAt !== undefined && `Closing Date: ${formatDate(closingAt)}`,
        `Official Notification PDF: ${notice.pdfUrl}`,
        extraction.text && `\nNotification Text:\n${extraction.text.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title: postsCount ? `${notice.title} (${postsCount} posts)` : notice.title,
        url: notice.pdfUrl,
        company: 'Institute of Banking Personnel Selection (IBPS)',
        location: 'India',
        postedAt: notice.postedAt,
        closingAt,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
