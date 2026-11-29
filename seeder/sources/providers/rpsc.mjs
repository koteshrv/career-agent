// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Rajasthan Public Service Commission (RPSC) — Government of Rajasthan
// Premier state public service commission conducting state and subordinate service
// competitive examinations, assistant professors, school lecturers, and scientific posts.
//
// Listing Page: https://rpsc.rajasthan.gov.in/viewcommon?Slice=RA
// Robots.txt: 404 (Allowed).
// Access Method: Server-rendered semantic HTML (.release-row) linking direct notice PDFs.
// Extraction: Direct PDF links in /Static/RecruitmentAdvertisements/*.pdf, text extracted via pdftotext, cached by URL hash.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://rpsc.rajasthan.gov.in';
const LIST_URL = `${SITE}/viewcommon?Slice=RA`;
const DEFAULT_MAX_NOTICES = 50;

// Browser-like UA to pass CDN/WAF inspection politely
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 (compatible; career-agent/1.0; +https://github.com/koteshrv/career-agent)';

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Corrigenda, results, marks, answer keys, withdrawn adverts, cancellations
const NON_OPENING_RE = /\b(?:corrigendum|results?|answer\s+keys?|marks?|admit\s+cards?|withdrawn|cancell?ation|interview\s+schedule|syllabus|bifurcation\s+of\s+post)\b/i;

/**
 * Parses RPSC recruitment advertisement HTML page into structured notice items.
 * Exported for testing.
 * @param {string} html
 */
export function parseRpscNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();

  const parts = html.split(/<div\s+class=[\x27"]release-row[\x27"]>/i);

  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const day = clean(part.match(/class=[\x27"][^\x27"]*day[^\x27"]*[\x27"]>([^<]+)<\/div>/i)?.[1]);
    const monthYear = clean(part.match(/class=[\x27"][^\x27"]*month[^\x27"]*[\x27"]>([^<]+)<\/div>/i)?.[1]);
    const title = clean(part.match(/class=[\x27"][^\x27"]*release-title[\x27"][^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const meta = clean(part.match(/class=[\x27"][^\x27"]*release-meta[\x27"][^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const href = part.match(/href=[\x27"]([^'\x27"]+\.pdf[^'\x27"]*)[\x27"]/i)?.[1]?.trim();

    if (!title || !href) continue;

    // Filter out corrigenda, withdrawn notices, results, marks
    if (NON_OPENING_RE.test(title) || NON_OPENING_RE.test(meta)) {
      continue;
    }

    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(href), SITE).href;
    } catch {
      continue;
    }

    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    // Published date from day + monthYear
    let postedAt;
    if (day && monthYear) {
      postedAt = parseIndianDate(`${day} ${monthYear}`);
    }

    // Advertisement reference
    const advtMatch = title.match(/\bAdvt\.?\s*(?:No\.?)?\s*([0-9/_-]+(?:\s*(?:to|-)\s*[0-9/_-]+)?)/i);
    const advtNo = advtMatch ? advtMatch[1].trim() : undefined;

    const postsCount = extractPostsCount(title);

    notices.push({
      title,
      meta,
      advtNo,
      pdfUrl,
      postedAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'rpsc',

  detect(entry) {
    if (entry?.provider === 'rpsc' || entry?.provider === 'rpsc-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/rpsc\.rajasthan\.gov\.in/i.test(careersUrl)) return { url: LIST_URL };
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
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    const parsed = parseRpscNotices(html);
    const openNotices = parsed.filter((n) => isOpen(n, now));
    const candidateNotices = openNotices.length ? openNotices : parsed;
    const sliced = candidateNotices.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      let pdfText = '';
      let deadline = undefined;
      let postsCount = notice.postsCount;

      if (notice.pdfUrl) {
        const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
          title: notice.title,
        });
        pdfText = extraction.text;
        if (extraction.deadline) deadline = extraction.deadline;
        if (!postsCount && extraction.postsCount) postsCount = extraction.postsCount;
      }

      // Check deadline expiry if extracted
      if (deadline !== undefined && !isOpen({ postedAt: notice.postedAt, closingAt: deadline }, now)) {
        continue;
      }

      const descLines = [
        notice.title,
        'Organization: Rajasthan Public Service Commission (RPSC)',
        notice.advtNo && `Advt. No.: ${notice.advtNo}`,
        notice.meta && `Exam / Cadre: ${notice.meta}`,
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Notice Date: ${formatDate(notice.postedAt)}`,
        deadline !== undefined && `Closing Date: ${formatDate(deadline)}`,
        `Official Notice PDF: ${notice.pdfUrl}`,
        pdfText && `\nNotice Text:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title: postsCount ? `${notice.title} (${postsCount} posts)` : notice.title,
        url: notice.pdfUrl,
        company: 'Rajasthan Public Service Commission (RPSC)',
        location: 'Ajmer, Rajasthan, India',
        country_code: 'IN',
        postedAt: notice.postedAt,
        closingAt: deadline,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
