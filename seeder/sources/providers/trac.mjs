// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// TRAC provider — adapts TRAC Jobs (apps.trac.jobs / feeds.trac.jobs) used across
// the UK National Health Service (NHS Trusts) and public sector health bodies.
//
// Feed URL: https://feeds.trac.jobs/job_list?feedid=<feedId>&SelfServiceRequest=true&_pg=<page>
// Returns JSON envelope: { content: "<html fragment>" }
// Canonical job URL: https://apps.trac.jobs/job/UK/...

import { decodeEntities } from './_html-entities.mjs';
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 20;
const MAX_PAGES_CAP = 100;
const INTER_PAGE_DELAY_MS = 250;

const ALLOWED_HOST_RE = /(^|\.)trac\.jobs$/i;
const APPS_ORIGIN = 'https://apps.trac.jobs';

/**
 * Guard that a TRAC URL is HTTPS and points to an allowed trac.jobs host.
 * @param {string} url
 * @returns {string}
 */
export function assertTracUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`trac: invalid URL: ${url}`);
  }
  if (u.protocol !== 'https:' || u.port) {
    throw new Error(`trac: forbidden url protocol/port: ${url}`);
  }
  if (!ALLOWED_HOST_RE.test(u.hostname)) {
    throw new Error(`trac: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves the numeric feedId from entry config, board, or URL.
 * @param {any} entry
 * @returns {{ feedId: string } | null}
 */
export function resolveTracFeed(entry) {
  if (entry?.trac?.feedId) {
    return { feedId: String(entry.trac.feedId).trim() };
  }
  if (entry?.trac?.feedid) {
    return { feedId: String(entry.trac.feedid).trim() };
  }
  if (typeof entry?.board === 'string') {
    const trimmed = entry.board.trim();
    const m = /^(?:feed:)?(\d+)$/i.exec(trimmed);
    if (m) return { feedId: m[1] };
  }
  for (const raw of [entry?.careers_url, entry?.url, entry?.api]) {
    if (typeof raw !== 'string' || !raw) continue;
    const m = /[?&]feedid=(\d+)/i.exec(raw) ||
              /JobsBoardID=["']?(\d+)/i.exec(raw) ||
              /data-FeedID=["']?(\d+)/i.exec(raw);
    if (m) return { feedId: m[1] };
  }
  return null;
}

/**
 * Parse an HTML snippet returned by feeds.trac.jobs/job_list into normalized job postings.
 * @param {string} html
 * @param {string} company
 * @returns {Array<{ title: string, url: string, company: string, location?: string }>}
 */
export function parseTracHtml(html, company) {
  if (typeof html !== 'string' || !html.trim()) return [];
  const jobRegex = /<li\b[^>]*class=["'](?:[^"']*\s)?hj-job(?:\s[^"']*)?["'][^>]*>([\s\S]*?)<\/li>/gi;
  const matches = [...html.matchAll(jobRegex)];
  const jobs = [];

  for (const match of matches) {
    const item = match[1];
    const aMatch = item.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/i);
    if (!aMatch) continue;

    let href = aMatch[1].trim();
    if (!href.startsWith('/job/')) continue;

    let cleanPath = href.split('?')[0].split('#')[0];
    let fullUrl = `${APPS_ORIGIN}${cleanPath}`;

    const titleMatch = item.match(/<div\b[^>]*class=["'](?:[^"']*\s)?hj-jobtitle(?:\s[^"']*)?["'][^>]*>([\s\S]*?)<\/div>/i) ||
                       item.match(/title=["']([^"']+)["']/i);
    if (!titleMatch) continue;

    const rawTitle = titleMatch[1].replace(/<[^>]+>/g, '').trim();
    const title = decodeEntities(rawTitle);
    if (!title) continue;

    const siteMatch = item.match(/<div\b[^>]*class=["'](?:[^"']*\s)?hj-site(?:\s[^"']*)?["'][^>]*>([\s\S]*?)<\/div>/i);
    let location = siteMatch ? decodeEntities(siteMatch[1].replace(/<[^>]+>/g, '').trim()) : '';
    if (!location) {
      const parts = cleanPath.split('/').filter(Boolean);
      // /job/UK/<Region>/<City>/<Trust>/...
      if (parts.length >= 4 && parts[1] === 'UK') {
        const city = parts[3].replace(/_/g, ' ');
        const region = parts[2].replace(/_/g, ' ');
        location = `${city}, ${region}, UK`;
      }
    }

    jobs.push({
      title,
      url: fullUrl,
      company: company || '',
      ...(location ? { location } : {})
    });
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'trac',

  detect(entry) {
    if (entry?.provider === 'trac') {
      const feed = resolveTracFeed(entry);
      return { url: feed ? `https://feeds.trac.jobs/job_list?feedid=${feed.feedId}` : (entry.careers_url || 'https://feeds.trac.jobs') };
    }
    const feed = resolveTracFeed(entry);
    if (feed) {
      return { url: `https://feeds.trac.jobs/job_list?feedid=${feed.feedId}` };
    }
    const raw = entry?.careers_url || entry?.url || entry?.api;
    if (typeof raw === 'string' && /trac\.jobs/i.test(raw)) {
      return { url: raw };
    }
    return null;
  },

  async fetch(entry, ctx) {
    const feed = resolveTracFeed(entry);
    if (!feed) {
      throw new Error(`trac: cannot derive feedId for ${entry?.name || 'entry'}`);
    }

    const encodedFeedId = safeEncodeURIComponent(feed.feedId);
    if (!encodedFeedId) {
      throw new Error(`trac: invalid feedId for ${entry?.name || 'entry'}`);
    }

    const maxEntry = Number.isInteger(entry?.max_pages) && entry.max_pages > 0 ? entry.max_pages : DEFAULT_MAX_PAGES;
    const maxPages = Math.min(maxEntry, MAX_PAGES_CAP, Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES_CAP);

    const allJobs = [];
    const seenUrls = new Set();

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) {
        await sleep(INTER_PAGE_DELAY_MS, ctx);
      }

      const apiUrl = `https://feeds.trac.jobs/job_list?feedid=${encodedFeedId}&SelfServiceRequest=true&_pg=${page}`;
      assertTracUrl(apiUrl);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, apiUrl, {
          redirect: 'error',
          headers: {
            'User-Agent': BROWSER_LIKE_USER_AGENT,
            'Accept': 'application/json, text/javascript, */*; q=0.01'
          }
        });
      } catch (err) {
        if (ctx?.maxPages) throw err;
        break;
      }

      if (json == null || (typeof json === 'object' && Object.keys(json).length === 0)) {
        break;
      }

      if (typeof json !== 'object' || json.content === null) {
        break;
      }

      if (typeof json.content !== 'string') {
        throw new Error(`trac: unexpected API response — expected object with content string, got ${typeof json.content}`);
      }

      const jobs = parseTracHtml(json.content, entry.name || '');
      if (jobs.length === 0) break;

      let newJobsCount = 0;
      for (const job of jobs) {
        if (!seenUrls.has(job.url)) {
          seenUrls.add(job.url);
          allJobs.push(job);
          newJobsCount++;
        }
      }

      if (jobs.length < PAGE_SIZE || newJobsCount === 0) {
        break;
      }
    }

    return allJobs;
  }
};
