// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Himalayas provider - board-wide remote jobs API
// (https://himalayas.app/jobs/api?limit=50). Returns { jobs: [...] }. The
// full feed is fetched so scan.mjs's title_filter / location_filter can do
// the local gating consistently with other zero-token board providers.
//
// TERMS (himalayas.app/api): every Apply action must use the supplied
// `applicationLink`, Himalayas must be credited with a visible source link, and
// listings must NOT be redistributed to other job boards or aggregators. This
// module keeps `url` = applicationLink (a himalayas.app job page) untouched and
// `company` = the real employer (`companyName`); downstream display must show
// "via Himalayas" and link that url. The payload carries the full description
// HTML inline. Pagination is cursor-based (`nextCursor` -> `?cursor=`), 20 jobs
// per page; `max_pages` on the entry (default 3, cap 25) bounds the walk.
//
// Wire in via a `job_boards:` entry with `provider: himalayas`.

import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry, sleep } from './_http.mjs';

const FEED_URL = 'https://himalayas.app/jobs/api?limit=50';
const TRUSTED_HOST = 'himalayas.app';
const DEFAULT_MAX_PAGES = 3;
const MAX_PAGES_CAP = 25;
const PAGE_DELAY_MS = 1500; // polite pacing between cursor pages
const RETRY_POLICY = { retries: 4, baseDelayMs: 2000, maxDelayMs: 30_000 };

/** @param {string} url */
function assertHimalayasUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`himalayas: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`himalayas: URL must use HTTPS: ${url}`);
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`himalayas: untrusted hostname "${parsed.hostname}" - must be ${TRUSTED_HOST}`);
  }
  return url;
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanHimalayasUrl(value) {
  const raw = cleanText(value);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const trusted = host === TRUSTED_HOST || host.endsWith(`.${TRUSTED_HOST}`);
    return parsed.protocol === 'https:' && trusted ? parsed.href : '';
  } catch {
    return '';
  }
}

function locationText(value) {
  if (!Array.isArray(value)) return '';
  return value
    .filter(v => typeof v === 'string' && v.trim())
    .map(v => v.trim())
    .join(', ');
}

// Himalayas pubDate is currently epoch seconds. Accept milliseconds and
// parseable date strings too so the parser survives small API shape changes.
function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

/** @type {Provider} */
export default {
  id: 'himalayas',

  detect(entry) {
    return entry?.provider === 'himalayas' ? { url: FEED_URL } : null;
  },

  /**
   * Fetches and normalizes postings from the Himalayas public feed.
   * @param {{ provider?: string }} entry - The job_boards entry being processed.
   * @param {{ fetchJson: (url: string, opts?: { redirect?: 'error'|'follow'|'manual' }) => Promise<any> }} ctx - HTTP context.
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    const mp = entry?.max_pages;
    const maxPages = Number.isInteger(mp) && mp > 0 ? Math.min(mp, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES;
    const out = [];
    let cursor = '';
    for (let page = 1; page <= maxPages; page++) {
      const feedUrl = assertHimalayasUrl(cursor ? `${FEED_URL}&cursor=${encodeURIComponent(cursor)}` : FEED_URL);
      // redirect:'error' prevents SSRF via server-side redirects; combined with
      // assertHimalayasUrl above it keeps the request pinned to himalayas.app.
      if (page > 1) await sleep(PAGE_DELAY_MS, ctx);
      // 429s seen in the 2026-11-20 run: backoff 2 s -> 4 s -> ... capped at 30 s, Retry-After honoured.
      const json = await fetchJsonWithRetry(ctx, feedUrl, { redirect: 'error' }, RETRY_POLICY);
      if (!json || !Array.isArray(json.jobs)) {
        throw new Error(`himalayas: unexpected API response - expected { jobs: [...] }, got keys: [${json ? Object.keys(json).join(', ') : 'null'}]`);
      }
      out.push(...parseHimalayasResponse(json));
      cursor = typeof json.nextCursor === 'string' ? json.nextCursor : '';
      if (!cursor || json.jobs.length === 0) break;
    }
    return out;
  },
};

/**
 * Parse Himalayas' public jobs API response. Exported for unit tests.
 *
 * Shape: `{ jobs: [...] }`, where each job currently carries `title`,
 * `companyName`, `locationRestrictions`, `applicationLink`, `guid`,
 * `pubDate`, and `companySlug`. `applicationLink` is preferred over `guid`
 * and used as the dedup key after HTTPS + host validation.
 *
 * @param {unknown} json - raw parsed API response
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number}>}
 */
export function parseHimalayasResponse(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.jobs)) return [];

  const jobs = [];
  for (const item of json.jobs) {
    if (!item || typeof item !== 'object') continue;

    const title = cleanText(item.title);
    if (!title) continue;

    const url = cleanHimalayasUrl(item.applicationLink) || cleanHimalayasUrl(item.guid);
    if (!url) continue;

    const job = {
      title,
      url,
      company: cleanText(item.companyName),
      location: locationText(item.locationRestrictions),
      postedAt: toEpochMs(item.pubDate),
    };
    // The full description as HTML: himalayas.app job pages answer 403 to fetchers, so this payload is
    // the JD itself. The Python side renders HTML descriptions (html_fragment_to_text) with their
    // structure; htmlToText would flatten it to one line and cut it at 4,000 characters.
    const html = typeof item.description === 'string' ? item.description.trim().slice(0, 100_000) : '';
    const description = (html && htmlToText(html) ? html : '') || cleanText(item.excerpt);
    if (description) job.description = description;
    jobs.push(job);
  }

  return jobs;
}
