// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Union Public Service Commission (UPSC), Government of India.
// Listing: https://www.upsc.gov.in/recruitment/recruitment-advertisement
// Robots.txt: unavailable (redirects to the homepage), so allowed. Terms: no automation clause.
// Structure: server-rendered list; each notice is one <li> with the advertisement number
//   and a direct PDF link. The HTML has no closing date, so the closing date (if any) comes
//   from the PDF text (pdftotext, cached per URL by _pdf-notice-helper). One job per notice.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { formatDate } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { getPdfNoticeText, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://www.upsc.gov.in';
const LIST_URL = `${SITE}/recruitment/recruitment-advertisement`;
const COMPANY = 'Union Public Service Commission (UPSC)';
const LOCATION = 'India';
const DEFAULT_MAX_NOTICES = 50;
const PDF_GAP_MS = 2000; // polite gap between notice PDF requests

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// <li>Advertisement No.13 - 2026 <a href="...pdf" ...> (982.32 KB) </a></li>
const NOTICE_RE = /<li>\s*(Advertisement\s+No\.?[^<]*?)\s*<a\b[^>]*\bhref="([^"]+\.pdf[^"]*)"/gi;

/**
 * Parses the UPSC recruitment advertisements list into notices.
 * Exported for testing.
 * @param {string} html
 * @returns {{ title: string, advtNo: string, pdfUrl: string }[]}
 */
export function parseUpscNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();
  for (const m of html.matchAll(NOTICE_RE)) {
    const label = clean(m[1]);
    const advtNo = label.replace(/^Advertisement\s+No\.?\s*/i, '').replace(/\s*-\s*/, '-').trim();
    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(m[2]).trim(), SITE).href;
    } catch {
      continue;
    }
    if (!advtNo || seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);
    notices.push({ title: `Advertisement No. ${advtNo}`, advtNo, pdfUrl });
  }
  return notices;
}

/**
 * Turns notices plus their PDF extraction into jobs, dropping expired ones.
 * Exported for testing.
 * @param {{ title: string, advtNo: string, pdfUrl: string }[]} notices
 * @param {Map<string, { text?: string, postsCount?: number, deadline?: number }>} extractions by pdfUrl
 * @param {number} now
 */
export function buildUpscJobs(notices, extractions, now) {
  const jobs = [];
  for (const notice of notices) {
    const ex = extractions.get(notice.pdfUrl) || {};
    const closingAt = ex.deadline;
    if (!isGovOpen({ closingAt }, now)) continue;
    const postsCount = ex.postsCount;
    const descLines = [
      notice.title,
      `Organization: ${COMPANY}`,
      postsCount !== undefined && `Posts: ${postsCount}`,
      closingAt !== undefined && `Closing Date: ${formatDate(closingAt)}`,
      `Official Notice PDF: ${notice.pdfUrl}`,
      ex.text && `\nNotice Text:\n${ex.text.slice(0, 5000)}`,
    ].filter(Boolean);
    jobs.push({
      title: postsCount ? `${notice.title} (${postsCount} posts)` : notice.title,
      url: notice.pdfUrl,
      company: COMPANY,
      location: LOCATION,
      country_code: 'IN',
      closingAt,
      postsCount,
      description: descLines.join('\n'),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'upsc',

  detect(entry) {
    if (entry?.provider === 'upsc' || entry?.provider === 'upsc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    try {
      if (/^(?:www\.)?upsc\.gov\.in$/i.test(new URL(careersUrl).hostname)) return { url: LIST_URL };
    } catch {}
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Number(entry?.now || ctx?.now || Date.now());

    const html = await fetchTextWithRetry(ctx, LIST_URL, {
      timeoutMs: 30_000,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    const notices = parseUpscNotices(html).slice(0, limit);
    /** @type {Map<string, { text?: string, postsCount?: number, deadline?: number }>} */
    const extractions = new Map();
    // Probe mode (maxPages set) skips PDF downloads: getPdfNoticeText returns empty text then.
    if (!probing) {
      for (let i = 0; i < notices.length; i++) {
        if (i > 0) await (typeof ctx?.sleep === 'function' ? ctx.sleep(PDF_GAP_MS) : new Promise((r) => setTimeout(r, PDF_GAP_MS)));
        extractions.set(notices[i].pdfUrl, await getPdfNoticeText(notices[i].pdfUrl, ctx, { title: notices[i].title, skipPacing: true }));
      }
    }
    return buildUpscJobs(notices, extractions, now);
  },
};
