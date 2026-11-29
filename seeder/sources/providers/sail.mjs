// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Steel Authority of India Limited (SAIL) career notices.
//
// Listings (server-rendered ASP.NET, public, no login):
//   https://sailcareers.com/Archive.aspx?Section=Jobs
//   https://sailcareers.com/Default.aspx?PlantName=<PLANT>   (14 plant filters)
// Each notice is a <span id="lblJobLinks"> anchor. Notices are PDFs on the S3 bucket
// (plant code and posting timestamp are in the filename) or ASPX pages on sailcareers.com.
// The listing has no closing date; the expiry rule is "open while listed, cap 6 months
// from posted date" (isGovOpen). PDFs are linked, not downloaded.
// Robots.txt returns HTTP 500 (IIS error page). Built on owner decision.

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { formatDate } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { DEFAULT_USER_AGENT } from './_pdf-notice-helper.mjs';

const SITE = 'https://sailcareers.com';
const ARCHIVE_URL = `${SITE}/Archive.aspx?Section=Jobs`;
const PLANT_CODES = ['BHILAI', 'BSP', 'CM', 'CR', 'DSP', 'IISCO', 'MTR', 'OTHERUNITS', 'RMD', 'RSP', 'SAIL-CFP', 'SAIL-UNITS', 'SPECIALPLANT', 'SSP'];
const PAGE_GAP_MS = 2000;
const DEFAULT_MAX_NOTICES = 200;

const clean = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// Plant code (from PDF filename prefix or the plant page) -> location shown on the job.
const PLANT_LOCATION = {
  BHILAI: 'Bhilai Steel Plant, Bhilai, Chhattisgarh, India',
  BSP: 'Bokaro Steel Plant, Bokaro, Jharkhand, India',
  RSP: 'Rourkela Steel Plant, Rourkela, Odisha, India',
  DSP: 'Durgapur Steel Plant, Durgapur, West Bengal, India',
  IISCO: 'IISCO Steel Plant, Burnpur, West Bengal, India',
  ISP: 'IISCO Steel Plant, Burnpur, West Bengal, India',
  SSP: 'Salem Steel Plant, Salem, Tamil Nadu, India',
  'SAIL-CFP': 'SAIL Chandrapur Ferro Alloy Plant, Chandrapur, Maharashtra, India',
  CM: 'SAIL Central Marketing Organisation, Kolkata, West Bengal, India',
};
const DEFAULT_LOCATION = 'Steel Authority of India Limited, India';

// Notices that are not openings: results, shortlists, call letters, admit cards,
// interview schedules, corrigenda, cut-offs, selected lists, verification notices.
const NON_OPENING_RE = /\b(?:results?|short-?listed?|shortlisting|provisionally\s+(?:selected|shortlisted)|selected\s+candidates?|list\s+of\s+candidates|call\s+letters?|admit\s+cards?|interview\s+schedule|interview\s+call|corrigendum|cut-?offs?|score\s*cards?|marks|tentative\s+date|online\s+verification|prospectus|empanelment|left\s+out\s+candidates|portal\s+malfunction)\b/i;

/**
 * Plant code of a notice: filename prefix (e.g. RSP_News & Jobs_...pdf), else the page's plant filter.
 * @param {string} href
 * @param {string} [pageCode]
 */
export function plantCodeOf(href, pageCode) {
  const file = decodeURIComponent(String(href).split('/').pop() || '');
  const m = file.match(/^(SAIL-CFP|SAIL-UNITS|SPECIALPLANT|OTHERUNITS|BHILAI|IISCO|SAIL|BSP|CM|CR|DSP|MTR|RMD|RSP|SSP)_/);
  if (m) return m[1];
  return pageCode || '';
}

/**
 * Parses one SAIL listing page (archive or plant filter) into notices.
 * Exported for testing.
 * @param {string} html
 * @param {string} [pageCode] plant filter the page came from, if any
 */
export function parseSailNotices(html, pageCode) {
  if (!html || typeof html !== 'string') return [];
  const start = html.indexOf('id="lblJobLinks"');
  if (start < 0) return [];
  const end = html.indexOf('id="lblDownloadLinks"', start);
  const seg = html.slice(start, end > start ? end : undefined);
  const notices = [];
  const seen = new Set();

  for (const m of seg.matchAll(/<a class=hcatlist href='([^']+)'[^>]*>\s*<img[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeEntities(m[1]).trim();
    // Login-gated pages are not followed.
    if (/login\.php/i.test(href)) continue;
    let url;
    try {
      url = new URL(href, SITE).href;
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const title = clean(m[2]);
    if (title && NON_OPENING_RE.test(title)) continue;

    const plant = plantCodeOf(href, pageCode);
    const stamp = href.match(/_(\d{2})(\d{2})(\d{4})_\d{6}\.pdf$/i);
    const postedAt = stamp ? Date.UTC(Number(stamp[3]), Number(stamp[2]) - 1, Number(stamp[1])) : undefined;

    notices.push({ title, url, plant, postedAt });
  }
  return notices;
}

/** @type {Provider} */
export default {
  id: 'sail',

  detect(entry) {
    if (entry?.provider === 'sail' || entry?.provider === 'sail-notices') return { url: ARCHIVE_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/sailcareers\.com/i.test(careersUrl)) return { url: ARCHIVE_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const maxNotices = Number(entry?.max_notices || ctx?.maxNotices || DEFAULT_MAX_NOTICES);
    const now = Number(entry?.now || ctx?.now || Date.now());
    const headers = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };

    const pages = [{ url: ARCHIVE_URL, code: '' }, ...PLANT_CODES.map((c) => ({
      url: `${SITE}/Default.aspx?PlantName=${c}`,
      code: c,
    }))];

    /** @type {ReturnType<typeof parseSailNotices>} */
    const all = [];
    const byUrl = new Set();
    for (let i = 0; i < pages.length; i++) {
      if (i > 0) await (ctx?.sleep ? ctx.sleep(PAGE_GAP_MS) : new Promise((r) => setTimeout(r, PAGE_GAP_MS)));
      const html = await fetchTextWithRetry(ctx, pages[i].url, { timeoutMs: 30_000, headers });
      for (const n of parseSailNotices(html, pages[i].code)) {
        if (byUrl.has(n.url)) continue;
        byUrl.add(n.url);
        all.push(n);
      }
    }

    const open = all.filter((n) => isGovOpen(n, now));
    return open.slice(0, maxNotices).map((n) => {
      const location = PLANT_LOCATION[n.plant] || DEFAULT_LOCATION;
      const title = n.title || `SAIL notice${n.postedAt !== undefined ? ` (${formatDate(n.postedAt)})` : ''}`;
      return {
        title,
        url: n.url,
        company: 'Steel Authority of India Limited (SAIL)',
        location,
        country_code: 'IN',
        postedAt: n.postedAt,
        description: [
          title,
          'Organization: Steel Authority of India Limited (SAIL)',
          `Unit: ${location}`,
          n.postedAt !== undefined && `Notice Date: ${formatDate(n.postedAt)}`,
          `Official Notice: ${n.url}`,
        ].filter(Boolean).join('\n'),
      };
    });
  },
};
