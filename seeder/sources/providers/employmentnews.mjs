// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Employment News (Government of India, Ministry of Information & Broadcasting)
// Official central portal for government vacancies, autonomous bodies, and PSUs.
//
// Endpoint: https://employmentnews.gov.in/NewEmp/MoreContentS.aspx?n=WebAdvertisement
// Robots.txt: 404 (Allowed).
// Structure: Web advertisements table published weekly. Each entry includes:
//   - Organization and recruitment title
//   - Issue dates
//   - Direct link to official notice PDF in /writereaddata/*.pdf
//   - PDF text extracted via pdftotext (with cached storage & 15 MB size cap).

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://employmentnews.gov.in';
const LIST_URL = `${SITE}/NewEmp/MoreContentS.aspx?n=WebAdvertisement`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/**
 * Extracts recruitment notice entries from the web advertisement page.
 * Exported for testing.
 * @param {string} html
 */
export function parseEmploymentNewsList(html) {
  if (!html || typeof html !== 'string') return [];
  const entries = [];
  const seen = new Set();

  // Every advertisement link has id matching RepEditorial_hh_...
  const linkMatches = [...html.matchAll(/<a\b[^>]*\bid="[^"]*RepEditorial_hh_\d+"[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];

  for (const [, href, rawText] of linkMatches) {
    const fullText = clean(rawText);
    if (!href || !fullText) continue;

    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(href).trim(), LIST_URL).href;
    } catch {
      continue;
    }

    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    // Format: "TITLE / ORG ( Issue no 31 , 31 October - 06 November 2026 )"
    let title = fullText;
    let org = 'Government of India';
    let postedAt;
    let closingAt;

    const issueMatch = fullText.match(/\(\s*Issue\s+no\s+\d+\s*,\s*(\d{1,2}\s+[A-Za-z]+)\s*-\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})\s*\)/i);
    if (issueMatch) {
      title = fullText.replace(issueMatch[0], '').replace(/[,\s-]+$/, '').trim();
      const endYear = issueMatch[2].match(/\d{4}$/)?.[0] || '2026';
      postedAt = parseIndianDate(`${issueMatch[1]} ${endYear}`);
      closingAt = parseIndianDate(issueMatch[2]);
    }

    // Extract ministry / department as org if mentioned
    const orgMatch = title.match(/,\s*(MINISTRY OF [^,]+|DEPARTMENT OF [^,]+)/i);
    if (orgMatch) {
      org = orgMatch[1].trim();
    } else if (title.includes(',')) {
      const parts = title.split(',').map((p) => p.trim());
      org = parts[parts.length - 1];
    }

    const postsCount = extractPostsCount(title);

    entries.push({
      title,
      org,
      pdfUrl,
      postedAt,
      closingAt,
      postsCount,
    });
  }

  return entries;
}

/** @type {Provider} */
export default {
  id: 'employmentnews',

  detect(entry) {
    if (entry?.provider === 'employmentnews') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/employmentnews\.gov\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
      },
    });

    const parsed = parseEmploymentNewsList(html);
    const sliced = parsed.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      const pdfExtraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
        title: notice.title,
      });

      const postsCount = notice.postsCount || pdfExtraction.postsCount;
      const closingAt = notice.closingAt || pdfExtraction.deadline;

      const descLines = [
        notice.title,
        `Organization: ${notice.org}`,
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Published: ${formatDate(notice.postedAt)}`,
        closingAt !== undefined && `Closing Date: ${formatDate(closingAt)}`,
        `Official Notice PDF: ${notice.pdfUrl}`,
        pdfExtraction.text && `\nNotice Details:\n${pdfExtraction.text.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title: postsCount ? `${notice.title} (${postsCount} posts)` : notice.title,
        url: notice.pdfUrl,
        company: notice.org,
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
