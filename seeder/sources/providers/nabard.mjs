// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// National Bank for Agriculture and Rural Development (NABARD)
// Apex development bank in India for agriculture and rural development financing.
//
// Endpoint: https://www.nabard.org/careers-notices1.aspx?cid=693&id=26
// Robots.txt: 404 (Allowed).
// Structure: Server-rendered HTML container with .career_row items:
//   - .career_title: Recruitment notice title
//   - .pdf-link: Direct link to official detailed advertisement PDF in /auth/writereaddata/CareerNotices/*.pdf
//   - .ext_link: Optional IBPS online application registration link
// Extraction: Text extracted via pdftotext, cached by URL SHA256.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { parseIndianDate, formatDate, findCity, isOpen, NO_DEADLINE_WINDOW_MS } from './_india-gov.mjs';
import { getPdfNoticeText, extractPostsCount, DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://www.nabard.org';
const LIST_URL = `${SITE}/careers-notices1.aspx?cid=693&id=26`;
const DEFAULT_MAX_NOTICES = 50;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Notices that are not openings: results, shortlists, cut-off marks, score cards, wait list,
// admit cards, call letters, exam center changes, syllabi, information handouts, pre-recruitment training.
const NON_OPENING_RE = /\b(?:results?|short-?listed?|select(?:ed)?(?:\s+list)?|selected\s+candidates|list\s+of\s+(?:provisionally\s+)?(?:qualified|selected|shortlisted|wait\s*listed)?\s*candidates|joining\s+instructions?|answer\s+keys?|admit\s+cards?|hall\s+tickets?|call\s+letters?|interview(?:\s+schedule)?|cancell?ation|corrigendum|provisional\s+offer|notice\s+regarding|score\s*cards?|cut-?offs?|marks?|wait\s*list(?:ed)?|roll\s*nos?|information\s*handout|syllabus|withdrawal|option\s*for\s*change|psychometric|proficiency\s*test|examination\s*centre|pre-?recruitment\s*training|mains?\s*examination)\b/i;

const REGIONS = [
  ['jharkhand', 'Jharkhand'],
  ['karnataka', 'Karnataka'],
  ['goa', 'Goa'],
  ['lucknow', 'Lucknow'],
  ['chhattisgarh', 'Chhattisgarh'],
  ['raipur', 'Raipur, Chhattisgarh'],
  ['jammu', 'Jammu'],
  ['bihar', 'Bihar'],
  ['patna', 'Patna'],
  ['kolkata', 'Kolkata'],
  ['delhi', 'Delhi'],
  ['mumbai', 'Mumbai'],
  ['bengaluru', 'Bengaluru'],
  ['hyderabad', 'Hyderabad'],
  ['chennai', 'Chennai'],
  ['pune', 'Pune'],
];

/**
 * Resolves location based on regional office or city mentioned in title,
 * falling back to NABARD Head Office in Mumbai.
 * @param {string} title
 */
export function resolveNabardLocation(title) {
  const low = String(title || '').toLowerCase();
  for (const [needle, place] of REGIONS) {
    if (new RegExp(String.raw`\b${needle}\b`, 'i').test(low)) {
      return place.includes('India') ? place : `${place}, India`;
    }
  }
  const city = findCity(title);
  if (city && city !== 'India') return `${city}, India`;
  return 'Mumbai, India';
}

/**
 * Parses dates embedded in notice title or PDF filename.
 * @param {string} title
 * @param {string} filename
 * @returns {number | undefined}
 */
export function parseNabardDate(title = '', filename = '') {
  const m1 = title.match(/\bdated\s*[:=-]?\s*(\d{1,2}[-./]\d{1,2}[-./]\d{4})/i);
  if (m1) {
    const d = parseIndianDate(m1[1]);
    if (d) return d;
  }
  const m2 = filename.match(/(?:^|[^0-9])(202\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
  if (m2) {
    const [y, m, d] = [Number(m2[1]), Number(m2[2]), Number(m2[3])];
    return Date.UTC(y, m - 1, d);
  }
  const m3 = filename.match(/\b(\d{1,2})[.-](\d{1,2})[.-](202\d)\b/);
  if (m3) {
    const d = parseIndianDate(`${m3[1]}-${m3[2]}-${m3[3]}`);
    if (d) return d;
  }
  return undefined;
}

/**
 * Parses the NABARD careers notices HTML into structured notice items.
 * Exported for testing.
 * @param {string} html
 */
export function parseNabardNotices(html) {
  if (!html || typeof html !== 'string') return [];
  const rows = html.split(/<div\b[^>]*class=["'][^"']*career_row[^"']*["'][^>]*>/i).slice(1);
  if (!rows.length) return [];

  const notices = [];
  const seen = new Set();

  for (const raw of rows) {
    const block = raw.split(/<div\b[^>]*class=["'][^"']*career_row[^"']*["'][^>]*>/i)[0];
    const titleMatch = block.match(/<div\b[^>]*class=["'][^"']*career_title[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    if (!titleMatch) continue;

    const rawTitle = clean(titleMatch[1]);
    if (!rawTitle || NON_OPENING_RE.test(rawTitle)) continue;

    // Primary PDF link
    const pdfMatches = [...block.matchAll(/href=["']([^"']*\.pdf[^"']*)["']/gi)].map((m) => m[1].trim());
    const pdfHref = pdfMatches.find((p) => p && !p.endsWith('/')) || null;
    if (!pdfHref) continue;

    let pdfUrl;
    try {
      pdfUrl = new URL(decodeEntities(pdfHref).trim(), SITE).href;
    } catch {
      continue;
    }

    if (seen.has(pdfUrl)) continue;
    seen.add(pdfUrl);

    // Online application link if present (e.g. IBPS portal)
    const extMatch = block.match(/<div\b[^>]*class=["'][^"']*ext_link[^"']*["'][^>]*>\s*<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    const applyUrl = extMatch && extMatch[1] && !extMatch[1].includes('javascript:') && extMatch[1].startsWith('http')
      ? decodeEntities(extMatch[1]).trim()
      : null;

    const filename = pdfHref.split('/').pop() || '';
    const postedAt = parseNabardDate(rawTitle, filename);
    const rawPosts = extractPostsCount(rawTitle);
    // Ignore false-positive 4-digit years like 2024-2026
    const postsCount = rawPosts && (rawPosts < 1990 || rawPosts > 2030) ? rawPosts : undefined;

    notices.push({
      title: rawTitle,
      pdfUrl,
      applyUrl,
      postedAt,
      postsCount,
    });
  }

  return notices;
}

/** @type {Provider} */
export default {
  id: 'nabard',

  detect(entry) {
    if (entry?.provider === 'nabard' || entry?.provider === 'nabard-notices') return { url: LIST_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/nabard\.org/i.test(careersUrl)) return { url: LIST_URL };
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

    const parsed = parseNabardNotices(html);
    const openOnly = entry?.all_notices !== true;
    const filtered = openOnly
      ? parsed.filter((n) => {
          if (n.closingAt !== undefined) return isOpen(n, now);
          if (n.postedAt !== undefined) return now - n.postedAt < NO_DEADLINE_WINDOW_MS;
          return true; // No deadline known yet, keep open
        })
      : parsed;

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

      // Check expiry after deadline extraction
      if (openOnly && closingAt !== undefined && !isOpen({ closingAt }, now)) {
        continue;
      }

      const location = resolveNabardLocation(notice.title);

      const descLines = [
        notice.title,
        'Organization: National Bank for Agriculture and Rural Development (NABARD)',
        postsCount !== undefined && `Posts: ${postsCount}`,
        notice.postedAt !== undefined && `Published: ${formatDate(notice.postedAt)}`,
        closingAt !== undefined && `Closing Date: ${formatDate(closingAt)}`,
        notice.applyUrl && `Apply Online: ${notice.applyUrl}`,
        notice.pdfUrl && `Official Notice PDF: ${notice.pdfUrl}`,
        pdfText && `\nNotice Details:\n${pdfText.slice(0, 5000)}`,
      ].filter(Boolean);

      const title = postsCount && !new RegExp(`\\b${postsCount}\\b`).test(notice.title)
        ? `${notice.title} (${postsCount} posts)`
        : notice.title;

      jobs.push({
        title,
        url: notice.pdfUrl || `${LIST_URL}#${encodeURIComponent(notice.title.slice(0, 50))}`,
        company: 'National Bank for Agriculture and Rural Development (NABARD)',
        location,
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
