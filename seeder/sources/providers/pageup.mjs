// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// PageUp provider — adapts PageUp People (careers.pageuppeople.com) ATS.
// Multi-tenant ATS widely used in AU, NZ, and UK higher education and enterprise.
// Endpoint:
//   GET https://careers.pageuppeople.com/<instId>/cw/en/search/?page-items=1000
// Requires header `X-Requested-With: XMLHttpRequest` returning a JSON envelope `{ results, count }`.
// `results` is an HTML fragment with job-link anchors, locations, and summaries.
// Detail endpoint:
//   GET https://careers.pageuppeople.com/<instId>/cw/en/job/<jobId>/<slug> (with XHR header)

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';

const INST_ID_RE = /^[0-9]+$/;
const HOST = 'https://careers.pageuppeople.com';
const INTER_REQUEST_DELAY_MS = 400;

export function assertPageUpUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`pageup: forbidden url protocol/port: ${url}`);
  if (u.hostname.toLowerCase() !== 'careers.pageuppeople.com') {
    throw new Error(`pageup: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves numeric institution ID from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolvePageUpBoard(entry) {
  if (entry?.pageup?.institutionId && INST_ID_RE.test(String(entry.pageup.institutionId).trim())) {
    return String(entry.pageup.institutionId).trim();
  }
  if (typeof entry?.board === 'string' && INST_ID_RE.test(entry.board.trim())) {
    return entry.board.trim();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.hostname.toLowerCase() === 'careers.pageuppeople.com') {
        const seg = u.pathname.replace(/^\/+/, '').split('/')[0];
        if (INST_ID_RE.test(seg)) return seg;
      }
    } catch {}
  }
  return null;
}

/**
 * Parses PageUp search results HTML fragment.
 * @param {string} html
 * @param {string} instId
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parsePageUpListing(html, instId, company) {
  if (typeof html !== 'string' || !html) return [];
  const jobs = [];
  const seen = new Set();

  // Pattern: match each a.job-link anchor and look ahead for location and summary
  const linkRe = /<a\b[^>]*class=["'][^"']*job-link[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html))) {
    const rawHref = m[1].trim();
    const rawTitle = m[2];
    const fullUrl = rawHref.startsWith('http') ? rawHref : `${HOST}${rawHref.startsWith('/') ? '' : '/'}${rawHref}`;
    if (seen.has(fullUrl)) continue;
    seen.add(fullUrl);

    const title = decodeEntities(rawTitle.replace(/<[^>]+>/g, '')).trim();
    if (!title) continue;

    // Grab surrounding chunk up to next job link
    const startIdx = m.index;
    const endIdx = html.indexOf('class="job-link"', startIdx + m[0].length);
    const chunk = html.slice(startIdx, endIdx !== -1 ? endIdx : undefined);

    const locMatch = /class=["'][^"']*location[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(chunk);
    const location = locMatch ? decodeEntities(locMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

    const summaryMatch = /class=["'][^"']*summary[^"']*["'][^>]*>([\s\S]*?)<\/tr>/i.exec(chunk) ||
                         /class=["'][^"']*summary[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(chunk);
    const summary = summaryMatch ? decodeEntities(summaryMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: fullUrl,
      company,
      location,
    };

    if (summary) job.description = summary;

    jobs.push(job);
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'pageup',

  detect(entry) {
    const instId = resolvePageUpBoard(entry);
    if (!instId) return null;
    return { url: `${HOST}/${instId}/cw/en/listing/` };
  },

  async fetch(entry, ctx) {
    const instId = resolvePageUpBoard(entry);
    if (!instId) {
      throw new Error(`pageup: cannot derive numeric institution ID for ${entry.name} — provide board "<id>" or careers_url matching careers.pageuppeople.com/<id>/`);
    }

    const searchUrl = assertPageUpUrl(`${HOST}/${instId}/cw/en/search/?page-items=1000`);
    const env = await fetchJsonWithRetry(ctx, searchUrl, {
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        accept: 'application/json',
      },
      redirect: 'error',
    });

    const jobs = parsePageUpListing(env?.results || '', instId, entry.name);

    // If descriptions are missing, or fetchDetails requested, enrich via detail endpoint
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const fetchDetails = entry?.pageup?.fetchDetails === true && ctxCap === Infinity;
    const detailLimit = entry?.pageup?.detailLimit || 25;

    const needDetail = jobs.filter(j => !j.description);
    const targets = fetchDetails ? jobs.slice(0, detailLimit) : needDetail.slice(0, detailLimit);

    for (let i = 0; i < targets.length; i++) {
      const job = targets[i];
      if (job.description && !fetchDetails) continue;
      await sleep(INTER_REQUEST_DELAY_MS, ctx);
      try {
        const detailUrl = assertPageUpUrl(job.url);
        const detEnv = await fetchJsonWithRetry(ctx, detailUrl, {
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            accept: 'application/json',
          },
          redirect: 'error',
        });
        if (detEnv?.results) {
          job.description = htmlToText(detEnv.results);
        }
      } catch {}
    }

    return jobs;
  },
};
