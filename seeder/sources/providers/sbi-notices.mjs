// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// State Bank of India (SBI) — Central Recruitment & Promotion Department (CRPD)
// Recruitment Notice provider with full notification PDF downloading and text extraction.
//
// Endpoint: https://sbi.bank.in/web/careers/current-openings (redirected from sbi.co.in/web/careers)
// Robots.txt: Allowed (Disallow:)
// Structure: Accordion listing per active recruitment advertisement (CRPD/SCO, CRPD/PO, CRPD/JA).
// Extraction: Downloads official multi-page detailed advertisement PDFs, extracts text via pdftotext,
// caches by SHA256 URL hash, and parses posts counts, qualifications, and registration deadlines.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://sbi.bank.in';
const LIST_URL = `${SITE}/web/careers/current-openings`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag, name) => decodeEntities(tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))?.[1] ?? '').trim();

function sbiAbsoluteUrl(href) {
  try {
    const u = new URL(decodeEntities(href).trim(), SITE);
    return u.protocol === 'https:' && u.hostname === 'sbi.bank.in' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Parses SBI current-openings accordions into recruitment notices.
 * Exported for testing.
 * @param {string} html
 */
export function parseSbiNotices(html) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const items = html.split(/<div class="accordion lateral/i).slice(1);
  if (!items.length) {
    if (/id="jobLinks"|current-openings/i.test(html)) return [];
    return [];
  }

  const notices = [];
  const seen = new Set();

  for (const item of items) {
    const advtNo = attr(item, 'data-articleid').replace(/^\d+\.\s*/, '');
    const [head, content = ''] = item.split(/accordion-content/i);
    const firstP = head.match(/<p>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    const heading = clean(firstP.replace(/<span\b[^>]*>[\s\S]*?<\/span>/gi, '').replace(/\(from[\s\S]*?\)/i, ''));
    if (!advtNo || !heading) continue;

    const regWindow = clean(firstP).match(/from\s+(\d{1,2}\.\d{1,2}\.\d{4})/i);
    const closing = clean(head).match(/LAST DATE TO APPLY\s*:\s*(\d{1,2}[-.]\d{1,2}[-.]\d{4})/i);

    // Advert PDF link (English link preferred)
    const advLi = content.match(/<li\b[^>]*>(?:(?!<\/li>)[\s\S])*?ADVERTISEMENT[\s\S]*?<\/li>/i)?.[0] ?? '';
    const links = [...advLi.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    const pdf = links.find(([, , label]) => /english/i.test(label)) ?? links[0];
    const pdfUrl = pdf ? sbiAbsoluteUrl(pdf[1]) : null;

    if (!pdfUrl || seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    const postedAt = parseIndianDate(regWindow?.[1]);
    const closingAt = parseIndianDate(closing?.[1]);
    const postsCount = extractPostsCount(heading);

    notices.push({
      advtNo,
      heading,
      pdfUrl,
      postedAt,
      closingAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'sbi-notices',

  detect(entry) {
    if (entry?.provider === 'sbi-notices') return { url: LIST_URL };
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

    const parsed = parseSbiNotices(html);
    const openNotices = parsed.filter((n) => n.closingAt !== undefined && isOpen(n, now));
    const sliced = openNotices.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
        title: notice.heading,
      });

      const postsCount = notice.postsCount || extraction.postsCount;
      const closingAt = notice.closingAt || extraction.deadline;

      const descLines = [
        `${notice.heading} (Advt. No. ${notice.advtNo})`,
        'Organization: State Bank of India (CRPD)',
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Registration Starts: ${formatDate(notice.postedAt)}`,
        closingAt !== undefined && `Last Date To Apply: ${formatDate(closingAt)}`,
        `Official Advertisement PDF: ${notice.pdfUrl}`,
        extraction.text && `\nAdvertisement Text:\n${extraction.text.slice(0, 5000)}`,
      ].filter(Boolean);

      const hasCountInHeading = postsCount && new RegExp(`\\b${postsCount}\\b`).test(notice.heading);
      const title = postsCount && !hasCountInHeading
        ? `${notice.heading} (Advt. No. ${notice.advtNo}) (${postsCount} posts)`
        : `${notice.heading} (Advt. No. ${notice.advtNo})`;

      jobs.push({
        title,
        url: notice.pdfUrl,
        company: 'State Bank of India',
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
