// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bhabha Atomic Research Centre (BARC) & Department of Atomic Energy (DAE)
// Central recruitment portal for BARC, constituent units, and DAE institutions.
//
// Endpoint: https://recruit.barc.gov.in/barcrecruit/nbArchive.jsp?unit=ADV
// Home / Active Board: https://recruit.barc.gov.in/barcrecruit/
// Robots.txt: Explicitly allowed (Disallow: /cgi-bin/)
// Documents: Direct links to official notice PDFs:
//   /barcrecruit/appmanager/UserApps/getDocument?action=docfile&pid=*
// Architecture: HTTP scraping via fetchTextWithRetry, PDF notice extraction via _pdf-notice-helper.mjs

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen, isNotAnOpening, filterTech } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const BASE_URL = 'https://recruit.barc.gov.in';
const ARCHIVE_URL = `${BASE_URL}/barcrecruit/nbArchive.jsp?unit=ADV`;
const HOME_URL = `${BASE_URL}/barcrecruit/`;
const DEFAULT_MAX_NOTICES = 50;
const HOME_DELAY_MS = 2000;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Specific BARC centre / facility locations
const PLACE_LOCATIONS = [
  ['trombay', 'Mumbai, Maharashtra'],
  ['mumbai', 'Mumbai, Maharashtra'],
  ['mysuru', 'Mysuru, Karnataka'],
  ['mysore', 'Mysuru, Karnataka'],
  ['kalpakkam', 'Kalpakkam, Tamil Nadu'],
  ['tarapur', 'Tarapur, Maharashtra'],
  ['rawatbhata', 'Rawatbhata, Rajasthan'],
  ['kolkata', 'Kolkata, West Bengal'],
  ['rmrc', 'Kolkata, West Bengal'],
  ['hyderabad', 'Hyderabad, Telangana'],
  ['delhi', 'New Delhi, Delhi'],
  ['chennai', 'Chennai, Tamil Nadu'],
];

/**
 * Resolves location to city and state, or India fallback.
 * @param {string} text
 */
export function resolveBarcLocation(text) {
  const low = String(text ?? '').toLowerCase();
  for (const [needle, loc] of PLACE_LOCATIONS) {
    if (new RegExp(String.raw`\b${needle}\b`, 'i').test(low)) return loc;
  }
  return 'India';
}

/**
 * Parses "Latest Openings" from BARC recruit home page.
 * Provides Start Date and Last Date (closingAt) per notice.
 * Exported for testing.
 * @param {string} html
 * @returns {Map<string, { pid?: string, advtNo?: string, place?: string, postedAt?: number, closingAt?: number }>}
 */
export function parseBarcLatestOpenings(html) {
  const map = new Map();
  if (typeof html !== 'string' || !html.trim()) return map;

  const idx = html.indexOf('Latest Openings');
  if (idx === -1) return map;

  const endIdx = html.indexOf('class="panel-footer"', idx);
  const section = endIdx !== -1 ? html.slice(idx, endIdx) : html.slice(idx, idx + 4000);
  const lis = [...section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];

  for (const [, li] of lis) {
    const pid = li.match(/[?&]pid=(\d+)/)?.[1];
    const cleanLi = li.replace(/<[^>]*>/g, ' ');
    const advtNo = cleanLi.match(/Advt\.\s*No\.\s*:\s*([^\n\r]+)/i)?.[1]?.trim();
    const place = cleanLi.match(/Place\s*:\s*([^\n\r]+)/i)?.[1]?.trim();
    const startDate = cleanLi.match(/Start\s*Date\s*:\s*(\d{1,2}[-./]\d{1,2}[-./]\d{4})/i)?.[1]?.trim();
    const lastDate = cleanLi.match(/Last\s*Date\s*:\s*(\d{1,2}[-./]\d{1,2}[-./]\d{4})/i)?.[1]?.trim();

    const info = {
      pid,
      advtNo,
      place,
      postedAt: parseIndianDate(startDate),
      closingAt: parseIndianDate(lastDate),
    };
    if (pid) map.set(`pid:${pid}`, info);
    if (advtNo) map.set(`advt:${advtNo.toLowerCase()}`, info);
  }

  return map;
}

/**
 * Parses BARC recruitment advertisement archive table (unit=ADV).
 * Drops results, shortlists, and duplicate Hindi rows.
 * Exported for testing.
 * @param {string} html
 */
export function parseBarcArchive(html) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const tbody = html.match(/<table id="notificationList"[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!tbody) return [];

  const rows = [...tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const notices = [];
  const seenPids = new Set();
  const seenAdvtEnglish = new Set();

  for (const [, row] of rows) {
    const tds = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 4) continue;

    const issueDateStr = clean(tds[0]);
    const advtNo = clean(tds[2]);
    const subjectCell = tds[3];

    // Direct document download link
    const docHref = subjectCell.match(/href="([^"]+)"/i)?.[1];
    if (!docHref) continue;

    const pid = docHref.match(/[?&]pid=(\d+)/i)?.[1];
    if (!pid || seenPids.has(pid)) continue;
    seenPids.add(pid);

    // Subject headline without anchor markup
    const subject = clean(subjectCell.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ''));
    if (!subject) continue;

    // Filter out results, shortlists, call letters, exam keys
    if (isNotAnOpening(subject)) continue;

    // Deduplicate duplicate notice rows (e.g. Hindi duplicate or identical subject under same Advt No)
    const isHindi = /\b(?:hindi(?:\s+version)?|\(hindi\))\b/i.test(subject);
    const advtKey = advtNo.toLowerCase();
    const noticeKey = `${advtKey}|${subject.toLowerCase()}`;
    if (seenAdvtEnglish.has(noticeKey) || (isHindi && seenAdvtEnglish.has(advtKey))) {
      continue;
    }

    let docUrl;
    try {
      docUrl = new URL(decodeEntities(docHref).trim(), BASE_URL).href;
    } catch {
      continue;
    }

    const postedAt = parseIndianDate(issueDateStr);
    const postsCount = extractPostsCount(subject);

    if (!isHindi && advtKey) {
      seenAdvtEnglish.add(advtKey);
      seenAdvtEnglish.add(noticeKey);
    }

    notices.push({
      pid,
      advtNo,
      subject,
      docUrl,
      postedAt,
      postsCount,
      isHindi,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'barc',

  detect(entry) {
    if (entry?.provider === 'barc' || entry?.provider === 'barc-notices') return { url: ARCHIVE_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/recruit\.barc\.gov\.in/i.test(careersUrl)) return { url: ARCHIVE_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const company = entry?.name || 'Bhabha Atomic Research Centre (BARC)';
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Date.now();

    const archiveHtml = await fetchTextWithRetry(ctx, ARCHIVE_URL, {
      timeoutMs: 30_000,
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
    });

    // In regular mode, check home page for exact last dates and centre locations
    let latestOpeningsMap = new Map();
    if (!probing) {
      try {
        await sleep(HOME_DELAY_MS, ctx);
        const homeHtml = await fetchTextWithRetry(ctx, HOME_URL, {
          timeoutMs: 30_000,
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
        });
        latestOpeningsMap = parseBarcLatestOpenings(homeHtml);
      } catch (err) {
        console.warn(`barc: home page latest openings unavailable (${err.message}) — using archive table`);
      }
    }

    const rawNotices = parseBarcArchive(archiveHtml);
    const candidateNotices = [];

    for (const n of rawNotices) {
      const homeInfo = latestOpeningsMap.get(`pid:${n.pid}`) || latestOpeningsMap.get(`advt:${n.advtNo.toLowerCase()}`);
      const postedAt = homeInfo?.postedAt ?? n.postedAt;
      const closingAt = homeInfo?.closingAt;
      const place = homeInfo?.place || '';

      if (!isOpen({ postedAt, closingAt }, now)) continue;

      candidateNotices.push({
        ...n,
        postedAt,
        closingAt,
        place,
      });
    }

    const wanted = filterTech('barc', entry, candidateNotices, (n) => n.subject);
    const sliced = wanted.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      let pdfText = '';
      let deadline = notice.closingAt;
      let postsCount = notice.postsCount;

      if (notice.docUrl) {
        const extraction = await getPdfNoticeText(notice.docUrl, ctx, {
          title: notice.subject,
        });
        pdfText = extraction.text;
        if (!deadline && extraction.deadline) deadline = extraction.deadline;
        if (!postsCount && extraction.postsCount) postsCount = extraction.postsCount;
      }

      const location = resolveBarcLocation(`${notice.place} ${notice.subject}`);
      const hasCountInSubject = postsCount && new RegExp(`\\b${postsCount}\\b`).test(notice.subject);
      const title = postsCount && !hasCountInSubject
        ? `${notice.subject} (Advt. No. ${notice.advtNo}) (${postsCount} posts)`
        : `${notice.subject} (Advt. No. ${notice.advtNo})`;

      const descLines = [
        `${notice.subject} (Advt. No. ${notice.advtNo})`,
        `Organization: ${company}`,
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Issue Date: ${formatDate(notice.postedAt)}`,
        deadline !== undefined && `Closing Date: ${formatDate(deadline)}`,
        notice.place && `Facility / Place: ${notice.place}`,
        `Official Notice Document: ${notice.docUrl}`,
        pdfText && `\nNotice Text:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        title,
        url: notice.docUrl,
        company,
        location,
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
