// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Bharat Petroleum Corporation Limited (BPCL) — Maharatna Central PSU
// Official recruitment portal and active job openings board.
//
// Endpoint: https://bharatpetroleum.in/Careers/Job-Openings
// (301-redirects to https://www.bharatpetroleum.in/careers/job-openings)
// Robots.txt: Explicitly allowed (/Careers/job-openings permitted)
// Notices: Direct PDF advertisement notices under /images/files/*.pdf
// Applications: Dedicated application portals (IBPS: https://ibpsreg.ibps.in/bpcl*)
// Extraction: HTML table parsing, date extension detection, and PDF text extraction via _pdf-notice-helper.mjs.

import https from 'node:https';
import http from 'node:http';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, isOpen, filterTech } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const PUBLIC_URL = 'https://bharatpetroleum.in/Careers/Job-Openings';
const TARGET_URL = 'https://www.bharatpetroleum.in/careers/job-openings';
const BASE_HOST = 'https://www.bharatpetroleum.in';
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export const slugify = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/**
 * Resolves location to city/state where available.
 * @param {string} text
 */
export function resolveBpclLocation(text) {
  const low = String(text ?? '').toLowerCase();
  if (/\bkochi\b/i.test(low)) return 'Kochi, Kerala';
  if (/\bmumbai\b/i.test(low)) return 'Mumbai, Maharashtra';
  if (/\bbina\b/i.test(low)) return 'Bina, Madhya Pradesh';
  if (/\bnoida\b/i.test(low)) return 'Noida, Uttar Pradesh';
  return 'India';
}

/**
 * Follows HTTP 301/302 redirects up to 5 hops if needed.
 * @param {string} url
 * @param {number} [hops]
 * @returns {Promise<string>}
 */
export function fetchBpclDirect(url, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 5) return reject(new Error('Too many redirects'));
    try {
      const parsed = new URL(url);
      const transport = parsed.protocol === 'https:' ? https : http;

      transport.get(
        parsed,
        {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
          timeout: 30_000,
        },
        (res) => {
          if (res.statusCode && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            const nextUrl = new URL(res.headers.location, url).href;
            return resolve(fetchBpclDirect(nextUrl, hops + 1));
          }
          if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
            return reject(new Error(`BPCL HTTP ${res.statusCode}`));
          }
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => resolve(data));
        }
      ).on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Fetches HTML handling the 301 redirect from bharatpetroleum.in to www.bharatpetroleum.in.
 * @param {string} url
 * @param {any} ctx
 */
export async function fetchBpclHtml(url, ctx) {
  const target = /bharatpetroleum\.in\/Careers\/Job-Openings/i.test(url) ? TARGET_URL : url;

  if (typeof ctx?.fetchText === 'function') {
    try {
      return await fetchTextWithRetry(ctx, target, {
        timeoutMs: 30_000,
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
    } catch (err) {
      // In case the runner passed the bare domain with strict redirect:error, try direct follow
      return await fetchBpclDirect(url);
    }
  }

  return await fetchBpclDirect(target);
}

/**
 * Parses BPCL job openings table.
 * Exported for testing.
 * @param {string} html
 */
export function parseBpclTable(html) {
  if (typeof html !== 'string' || !html.trim()) return [];
  // Strip HTML comments first to ignore commented-out dates and notices
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, '');
  const table = cleanHtml.match(/<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) return [];

  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const notices = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i][1];
    const tds = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 4) continue;

    const no = clean(tds[0]);
    const postsCell = tds[1];
    const advCell = tds[2];
    const lastDateCell = tds[3];

    // Find official advertisement PDF link
    const links = [...advCell.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    const pdfMatch =
      links.find(([, href, text]) => /\.pdf\b/i.test(href) && /advertisement|notification|view/i.test(text)) ||
      links.find(([, href]) => /\.pdf\b/i.test(href));

    if (!pdfMatch) continue;
    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(pdfMatch[1]).trim(), TARGET_URL).href;
    } catch {
      continue;
    }

    // Online application portal link (e.g. IBPS)
    const applyMatch = links.find(([, href]) => /ibps/i.test(href) || /apply/i.test(href));
    let applyUrl;
    if (applyMatch) {
      try {
        applyUrl = new URL(decodeEntities(applyMatch[1]).trim(), TARGET_URL).href;
      } catch {}
    }

    // Parse closing / last date
    const lastDateStr = clean(lastDateCell);
    let closingAt = parseIndianDate(lastDateStr);

    // Check updates in advertisement cell for extended deadline
    const extMatch = clean(advCell).match(/extended\s+to\s+([0-9]{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+,?\s+[0-9]{4}|\d{1,2}[-./]\d{1,2}[-./]\d{4})/i);
    if (extMatch) {
      const extDate = parseIndianDate(extMatch[1].replace(/(?:st|nd|rd|th)/i, ''));
      if (extDate !== undefined && (closingAt === undefined || extDate > closingAt)) {
        closingAt = extDate;
      }
    }

    // Parse opening / posted date if mentioned
    const openMatch = clean(advCell).match(/open\s+from\s+([0-9]{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+,?\s+[0-9]{4}|\d{1,2}[-./]\d{1,2}[-./]\d{4})/i);
    const postedAt = openMatch ? parseIndianDate(openMatch[1].replace(/(?:st|nd|rd|th)/i, '')) : undefined;

    // Parse posts: drive heading and numbered list of posts
    const lines = postsCell
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .split('\n')
      .map(clean)
      .filter(Boolean);

    const driveTitle = lines[0] || 'BPCL Recruitment';
    const enumeratedPosts = [];

    for (let j = 0; j < lines.length; j++) {
      const line = lines[j];
      const m = line.match(/^(\d+)\.\s*(.+)$/);
      if (m) {
        enumeratedPosts.push({
          num: m[1],
          title: clean(m[2]),
        });
      }
    }

    notices.push({
      no,
      driveTitle,
      enumeratedPosts,
      pdfUrl,
      applyUrl,
      postedAt,
      closingAt,
      rawContext: `${driveTitle} ${lines.join(' ')}`,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'bpcl',

  detect(entry) {
    if (entry?.provider === 'bpcl' || entry?.provider === 'bpcl-notices') return { url: TARGET_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/bharatpetroleum\.in/i.test(careersUrl)) return { url: TARGET_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const company = entry?.name || 'Bharat Petroleum Corporation Limited';
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const probing = Number(ctx?.maxPages) > 0;
    const limit = probing ? Math.min(3, maxNotices) : maxNotices;
    const now = Date.now();

    const fetchUrl = entry?.careers_url || TARGET_URL;
    const html = await fetchBpclHtml(fetchUrl, ctx);

    const rawNotices = parseBpclTable(html);
    const openNotices = rawNotices.filter((n) => isOpen({ postedAt: n.postedAt, closingAt: n.closingAt }, now));

    const jobs = [];

    for (const notice of openNotices) {
      if (jobs.length >= limit) break;

      let pdfText = '';
      let deadline = notice.closingAt;

      if (!probing && notice.pdfUrl) {
        const extraction = await getPdfNoticeText(notice.pdfUrl, ctx, {
          title: notice.driveTitle,
        });
        pdfText = extraction.text;
        if (!deadline && extraction.deadline) deadline = extraction.deadline;
      }

      const location = resolveBpclLocation(notice.rawContext);

      // When individual posts are clearly enumerated, emit one job per post with a stable URL.
      // Otherwise emit one job for the notice.
      if (notice.enumeratedPosts.length > 0) {
        for (const post of notice.enumeratedPosts) {
          if (jobs.length >= limit) break;

          const jobTitle = `${post.title} - ${notice.driveTitle}`;
          const postSlug = slugify(post.title);
          const jobUrl = `${notice.pdfUrl}?post=${postSlug}`;

          const descLines = [
            jobTitle,
            `Organization: ${company}`,
            notice.postedAt !== undefined && `Opening Date: ${formatDate(notice.postedAt)}`,
            deadline !== undefined && `Closing Date: ${formatDate(deadline)}`,
            `Official Advertisement PDF: ${notice.pdfUrl}`,
            notice.applyUrl && `Online Application Portal: ${notice.applyUrl}`,
            pdfText && `\nNotice Details:\n${pdfText.slice(0, 5000)}`,
          ].filter(Boolean);

          jobs.push({
            title: jobTitle,
            url: jobUrl,
            company,
            location,
            country_code: 'IN',
            postedAt: notice.postedAt,
            closingAt: deadline,
            description: descLines.join('\n'),
          });
        }
      } else {
        const descLines = [
          notice.driveTitle,
          `Organization: ${company}`,
          notice.postedAt !== undefined && `Opening Date: ${formatDate(notice.postedAt)}`,
          deadline !== undefined && `Closing Date: ${formatDate(deadline)}`,
          `Official Advertisement PDF: ${notice.pdfUrl}`,
          notice.applyUrl && `Online Application Portal: ${notice.applyUrl}`,
          pdfText && `\nNotice Details:\n${pdfText.slice(0, 5000)}`,
        ].filter(Boolean);

        jobs.push({
          title: notice.driveTitle,
          url: notice.pdfUrl,
          company,
          location,
          country_code: 'IN',
          postedAt: notice.postedAt,
          closingAt: deadline,
          description: descLines.join('\n'),
        });
      }
    }

    return filterTech('bpcl', entry, jobs, (j) => j.title);
  },
};
