// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bharat Electronics Limited (BEL) — Navratna Defence PSU, Ministry of Defence
// Premier aerospace and defence electronics company in India.
//
// Endpoint: https://bel-india.in/job-notifications/
// Robots.txt: 200 (Allow: /).
// Structure: Server-rendered HTML cards (.career-result-box) with:
//   - Job title (h2)
//   - Official detailed advertisement PDF link (.advertisements a[href$=".pdf"])
//   - Online application link (e.g. jobapply.in/..., cdn.digialm.com/...)
//   - Unit location (.loaction-job)
//   - Last date to apply (.jon-lastdate)
//   - PDF text extracted via pdftotext, cached by URL hash with 15 MB size cap.

import https from 'node:https';
import { createHash } from 'node:crypto';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen, findCity } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://bel-india.in';
const LIST_URL = 'https://bel-india.in/job-notifications/';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

const UNIT_LOCATIONS = [
  ['ghaziabad', 'Ghaziabad, Uttar Pradesh'],
  ['kotdwar', 'Kotdwar, Uttarakhand'],
  ['navi mumbai', 'Navi Mumbai, Maharashtra'],
  ['mumbai', 'Mumbai, Maharashtra'],
  ['bengaluru', 'Bengaluru, Karnataka'],
  ['bangalore', 'Bengaluru, Karnataka'],
  ['new delhi', 'New Delhi, Delhi'],
  ['delhi', 'New Delhi, Delhi'],
  ['hyderabad', 'Hyderabad, Telangana'],
  ['machilipatnam', 'Machilipatnam, Andhra Pradesh'],
  ['pune', 'Pune, Maharashtra'],
  ['chennai', 'Chennai, Tamil Nadu'],
  ['panchkula', 'Panchkula, Haryana'],
];

/**
 * Standardizes BEL location to city, state or India.
 * Selects the unit location appearing earliest in the text.
 * @param {string} rawLoc
 * @param {string} [title]
 * @returns {string}
 */
export function parseBelLocation(rawLoc, title = '') {
  const text = `${rawLoc || ''} ${title || ''}`.toLowerCase();
  let best = null;
  for (const [needle, loc] of UNIT_LOCATIONS) {
    const idx = text.search(new RegExp(String.raw`\b${needle}\b`, 'i'));
    if (idx >= 0 && (best === null || idx < best.idx)) {
      best = { idx, loc };
    }
  }
  if (best) return best.loc;
  const city = findCity(text);
  return city !== 'India' ? city : 'India';
}

/**
 * Downloads HTML using native https (TLS verification stays on)
 * for the unbundled intermediate Sectigo CA on bel-india.in.
 * @param {string} url
 * @returns {Promise<string>}
 */
export function fetchBelHtml(url) {
  return new Promise((resolve, reject) => {
    https.get(
      url,
      {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        timeout: 30_000,
      },
      (res) => {
        if (res.statusCode && [301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
          const next = new URL(res.headers.location, url).href;
          return resolve(fetchBelHtml(next));
        }
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          return reject(new Error(`BEL HTTP ${res.statusCode}`));
        }
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve(data));
      }
    ).on('error', reject);
  });
}

/**
 * Parses BEL job-notifications HTML into structured notice objects.
 * Exported for testing.
 * @param {string} html
 */
export function parseBelNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const notices = [];
  const seen = new Set();

  const startTag = '<div class="career-result-box">';
  let pos = 0;
  const blocks = [];
  while ((pos = html.indexOf(startTag, pos)) !== -1) {
    const next = html.indexOf(startTag, pos + startTag.length);
    const end = next !== -1 ? next : html.indexOf('</section>', pos);
    blocks.push(html.slice(pos, end !== -1 ? end : pos + 5000));
    pos += startTag.length;
  }

  for (const block of blocks) {
    const titleMatch = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const rawTitle = titleMatch ? clean(titleMatch[1]) : '';
    if (!rawTitle) continue;

    // Extract location
    const locMatch = block.match(/<div\b[^>]*class="[^"]*loaction-job[^"]*"[^>]*>[\s\S]*?<b>Location:<\/b>\s*([^<]*)<\/p>/i);
    const rawLoc = locMatch ? clean(locMatch[1]) : '';
    const location = parseBelLocation(rawLoc, rawTitle);

    // Extract last date
    const dateMatch = block.match(/<div\b[^>]*class="[^"]*jon-lastdate[^"]*"[^>]*>[\s\S]*?<b>Last Date to Apply:<\/b>\s*([^<]*)<\/p>/i);
    const rawLastDate = dateMatch ? clean(dateMatch[1]) : '';
    const closingAt = rawLastDate ? parseIndianDate(rawLastDate) : undefined;

    // Extract PDF links - prioritize detailed advertisement over certificates
    const pdfMatches = [...block.matchAll(/<a\b[^>]*\bhref="([^"]+\.pdf[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)];
    let primaryPdfUrl = null;
    let fallbackPdfUrl = null;

    for (const [, href, linkText] of pdfMatches) {
      let absoluteUrl;
      try {
        absoluteUrl = new URL(decodeEntities(href).trim(), SITE).href;
      } catch {
        continue;
      }
      if (!fallbackPdfUrl) fallbackPdfUrl = absoluteUrl;
      const text = clean(linkText).toLowerCase();
      if (/detailed\s+advertisement|advertisement|job\s+description|advt|mit-ad/i.test(text) ||
          /adv|advertisement|job-description/i.test(absoluteUrl)) {
        primaryPdfUrl = absoluteUrl;
        break;
      }
    }
    const pdfUrl = primaryPdfUrl || fallbackPdfUrl;

    // Extract online application link if present (e.g. jobapply.in, cdn.digialm.com)
    const applyMatches = [...block.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    let applyUrl = null;
    for (const [, href] of applyMatches) {
      const decoded = decodeEntities(href).trim();
      if (!decoded.endsWith('.pdf') && (decoded.includes('jobapply.in') || decoded.includes('digialm.com'))) {
        applyUrl = decoded;
        break;
      }
    }

    const noticeUrl = pdfUrl || applyUrl || `${SITE}/job-notifications/#${encodeURIComponent(rawTitle.slice(0, 40))}`;
    if (seen.has(noticeUrl)) continue;
    seen.add(noticeUrl);

    const postsCount = extractPostsCount(rawTitle);

    notices.push({
      id: `bel-${createHash('sha256').update(noticeUrl).digest('hex').slice(0, 16)}`,
      title: rawTitle,
      url: noticeUrl,
      pdfUrl,
      applyUrl,
      location,
      closingAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'bel-notices',

  detect(entry) {
    if (entry?.provider === 'bel-notices' || entry?.provider === 'bel') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/bel-india\.in/i.test(careersUrl)) return { url: LIST_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Date.now();

    let html;
    if (typeof ctx?.fetchText === 'function') {
      try {
        html = await ctx.fetchText(LIST_URL, { headers: { 'User-Agent': DEFAULT_USER_AGENT } });
      } catch {
        html = await fetchBelHtml(LIST_URL);
      }
    } else {
      html = await fetchBelHtml(LIST_URL);
    }

    const parsed = parseBelNotices(html);
    // Filter expired notices: closing date must be today or in the future
    const openNotices = parsed.filter((n) => n.closingAt === undefined || isOpen(n, now));
    const targetNotices = (openNotices.length > 0 || probing) ? openNotices : parsed;
    const sliced = targetNotices.slice(0, limit);
    const jobs = [];

    for (const notice of sliced) {
      let pdfText = '';
      let postsCount = notice.postsCount;
      let deadline = notice.closingAt;

      if (notice.pdfUrl) {
        const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
          title: notice.title,
        });
        pdfText = extraction.text;
        if (!postsCount && extraction.postsCount) postsCount = extraction.postsCount;
        if (!deadline && extraction.deadline) deadline = extraction.deadline;
      }

      const descLines = [
        notice.title,
        'Organization: Bharat Electronics Limited (BEL)',
        notice.location && `Location: ${notice.location}`,
        postsCount !== undefined && `Posts: ${postsCount}`,
        deadline !== undefined && `Last Date to Apply: ${formatDate(deadline)}`,
        notice.pdfUrl && `Official Notification PDF: ${notice.pdfUrl}`,
        notice.applyUrl && `Online Application: ${notice.applyUrl}`,
        pdfText && `\nNotice Details:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      jobs.push({
        id: notice.id,
        title: postsCount ? `${notice.title} (${postsCount} posts)` : notice.title,
        url: notice.url,
        company: entry?.name || 'Bharat Electronics Limited',
        country_code: 'IN',
        location: notice.location,
        closingAt: deadline,
        postsCount,
        description: descLines.join('\n'),
      });
    }

    return jobs;
  },
};
