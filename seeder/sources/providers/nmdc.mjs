// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// NMDC Limited - Navratna mining PSU under the Ministry of Steel.
// Page: https://www.nmdc.co.in/careers (Angular). The page loads its career list with
//   GET https://www.nmdc.co.in/cms-admin/api/others/Careers?lang=En
// and sends a public `apikey` request header with it. That header is not hardcoded here:
// plain headless Chrome (system /usr/bin/google-chrome, no stealth) opens the careers page,
// and the headers of the page's own career-list request are replayed as they are, minus the
// headers the browser manages itself. Header values are never logged, stored or returned.
// Metadata and links only: notice PDFs are linked, never downloaded.
// No closing date exists in the API, so isGovOpen applies (listed = open, 6-month cap).

import { existsSync } from 'node:fs';
import { fetchJsonWithRetry } from './_http.mjs';
import { parseIndianDate, formatDate, findCity } from './_india-gov.mjs';
import { isGovOpen } from './_gov-expiry.mjs';
import { markupToText } from '../page-text.mjs';

const SITE = 'https://www.nmdc.co.in';
const PAGE_URL = `${SITE}/careers`;
const API_URL = `${SITE}/cms-admin/api/others/Careers?lang=En`;
const COMPANY = 'NMDC Limited';
const DEFAULT_MAX_NOTICES = 50;
const GAP_MS = 2000;
const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome';

// Headers the browser sets or controls itself; everything else the page sent is replayed.
const BROWSER_MANAGED = /^(sec-|user-agent$|host$|connection$|accept-encoding$|cookie$|referer$|origin$|priority$|upgrade-insecure-requests$)/i;

// Listed, but not job openings: results, shortlists, admissions, scholarships and CSR schemes.
const NOT_AN_OPENING_RE = /\b(?:provisionally|list of candidates|short-?listed|selected candidates|results?|call letters?|admit cards?|admissions?|scholarship|yojana|csr|cancell?ed|corrigendum)\b/i;

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Opens the careers page in plain headless Chrome and returns the request headers the page
 * sent with its career-list call, minus browser-managed ones. Exported so a caller can
 * inject a stub in tests; never called from tests.
 * @returns {Promise<Record<string, string>>}
 */
export async function capturePageApiHeaders() {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ ...(existsSync(CHROME_PATH) ? { executablePath: CHROME_PATH } : {}), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await (await browser.newContext()).newPage();
    const request = page.waitForRequest((r) => r.url().includes('/cms-admin/api/others/Careers'), { timeout: 60_000 });
    request.catch(() => {});
    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const sent = await (await request).allHeaders();
    return Object.fromEntries(Object.entries(sent).filter(([k]) => !BROWSER_MANAGED.test(k)));
  } catch (err) {
    throw new Error(`nmdc: the careers page did not send its career-list request (${err?.name || 'error'})`);
  } finally {
    await browser.close();
  }
}

/**
 * Parses the NMDC careers API payload into job objects. Exported for testing.
 * An item with no closing date gets none (isGovOpen decides). Duplicate links are kept once.
 * @param {any} json
 * @param {number} now
 */
export function parseNmdcCareers(json, now) {
  const list = json?.data?.career_list;
  if (!Array.isArray(list)) {
    const keys = Object.keys(json?.data ?? {}).join(',') || 'none';
    throw new Error(`nmdc: careers payload has no data.career_list (data keys: ${keys})`);
  }
  const jobs = [];
  const seen = new Set();

  for (const item of list) {
    const title = clean(item?.title);
    if (!title || NOT_AN_OPENING_RE.test(title)) continue;

    const postedAt = parseIndianDate(clean(item?.date));
    const body = typeof item?.content === 'string' ? item.content : '';
    const attachment = clean(item?.attachment);

    // Official notice PDF on the NMDC site; else the apply link inside the item body; else the page itself.
    let url;
    if (attachment.startsWith('/')) {
      url = `${SITE}/cms-admin${attachment}`;
    } else {
      const apply = [...body.matchAll(/href="(https:\/\/[^"]+)"/gi)].map((m) => m[1])[0];
      url = apply ?? `${PAGE_URL}?career=${encodeURIComponent(String(item?.id ?? title))}`; // query, not #fragment: url-key drops fragments
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const text = markupToText(body).slice(0, 5000);
    if (/mozambique|overseas|abroad/i.test(`${title} ${text}`)) continue; // not an India post
    const job = {
      title,
      url,
      company: COMPANY,
      location: findCity(`${title} ${text}`),
      country_code: 'IN',
      postedAt,
      closingAt: undefined,
      description: [
        title,
        `Organization: ${COMPANY}`,
        postedAt !== undefined && `Notice Date: ${formatDate(postedAt)}`,
        `Official Notice: ${url}`,
        text && `\nNotice Text:\n${text}`,
      ].filter(Boolean).join('\n'),
    };
    if (isGovOpen(job, now)) jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'nmdc',

  detect(entry) {
    if (entry?.provider === 'nmdc') return { url: PAGE_URL };
    const careersUrl = entry?.careers_url || entry?.url || '';
    if (/^https:\/\/(?:www\.)?nmdc\.co\.in\b/i.test(careersUrl)) return { url: PAGE_URL };
    return null;
  },

  async fetch(entry, ctx) {
    const now = Number(entry?.now || ctx?.now || Date.now());
    const maxNotices = Number(entry?.max_notices || DEFAULT_MAX_NOTICES);

    const headers = await (ctx?.pageHeaders ?? capturePageApiHeaders)();
    await (ctx?.sleep ? ctx.sleep(GAP_MS) : new Promise((r) => setTimeout(r, GAP_MS)));

    const json = await fetchJsonWithRetry(ctx, API_URL, {
      headers: { ...headers, accept: headers.accept ?? 'application/json, text/plain, */*' },
      redirect: 'error',
      timeoutMs: 30_000,
    });
    return parseNmdcCareers(json, now).slice(0, maxNotices);
  },
};
