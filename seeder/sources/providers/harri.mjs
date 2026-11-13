// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Harri provider — adapts Harri (harri.com) hospitality ATS API on gateway.harri.com.
// Profile lookup:
//   GET https://gateway.harri.com/core/api/v1/profile/slug/<slug>
// Job search:
//   POST https://gateway.harri.com/core/api/v1/harri_search/search_jobs
// Job detail (HTML description):
//   GET https://gateway.harri.com/core-reader/api/v1/profile/job/<id>

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const API_BASE = 'https://gateway.harri.com';
const SITE_BASE = 'https://harri.com';
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const INTER_REQUEST_DELAY_MS = 250;

export function assertHarriUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`harri: forbidden url protocol/port: ${url}`);
  const host = u.hostname.toLowerCase();
  if (host !== 'gateway.harri.com' && host !== 'harri.com') {
    throw new Error(`harri: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves brand slug from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveHarriSlug(entry) {
  if (entry?.harri?.slug && SLUG_RE.test(String(entry.harri.slug))) {
    return String(entry.harri.slug).trim().toLowerCase();
  }
  if (typeof entry?.board === 'string' && SLUG_RE.test(entry.board.trim())) {
    return entry.board.trim().toLowerCase();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.hostname.toLowerCase() === 'harri.com') {
        const seg = u.pathname.replace(/^\/+/, '').split('/')[0];
        if (SLUG_RE.test(seg) && seg !== 'job' && seg !== 'login') {
          return seg.toLowerCase();
        }
      }
    } catch {}
  }
  return null;
}

function slugify(text) {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Maps Harri listed job row into a Job object.
 * @param {any} j
 * @param {string} boardSlug
 * @param {string} company
 * @returns {import('./_types.js').Job | null}
 */
export function parseHarriJob(j, boardSlug, company) {
  if (!j || !j.id) return null;
  const id = String(j.id).trim();
  const safeId = safeEncodeURIComponent(id);
  if (!safeId) return null;

  const rawTitle = j.position?.name || j.aliasPosition || '';
  const title = decodeEntities(String(rawTitle)).trim();
  if (!title) return null;

  const storeSlug = j.brand?.slug ? String(j.brand.slug).trim() : boardSlug;
  const titleSlug = slugify(title);
  const url = `${SITE_BASE}/${storeSlug}/job/${safeId}-${titleSlug}`;

  let location = '';
  if (Array.isArray(j.locations) && j.locations.length > 0) {
    const loc = j.locations[0];
    const parts = [loc.city, loc.state, loc.country].filter(Boolean);
    location = parts.map(s => decodeEntities(String(s).trim())).join(', ');
  }

  let postedAt;
  if (j.publishTime) {
    const ts = Date.parse(j.publishTime);
    if (!Number.isNaN(ts)) postedAt = ts;
  }

  /** @type {import('./_types.js').Job} */
  return {
    title,
    url,
    company,
    location,
    postedAt,
  };
}

/** @type {Provider} */
export default {
  id: 'harri',

  detect(entry) {
    const slug = resolveHarriSlug(entry);
    if (!slug) return null;
    return { url: `${SITE_BASE}/${slug}` };
  },

  async fetch(entry, ctx) {
    const slug = resolveHarriSlug(entry);
    if (!slug) {
      throw new Error(`harri: cannot derive brand slug for ${entry.name} — provide board "<slug>" or careers_url on harri.com/<slug>`);
    }

    // Step 1: Look up brand ID
    const profileUrl = assertHarriUrl(`${API_BASE}/core/api/v1/profile/slug/${slug}`);
    const profileRes = await fetchJsonWithRetry(ctx, profileUrl, {
      headers: { accept: 'application/json' },
      redirect: 'error',
    });

    const brandId = profileRes?.data?.id;
    if (!brandId) {
      throw new Error(`harri: brand slug "${slug}" returned no brand id`);
    }

    // Step 2: Search jobs
    const searchUrl = assertHarriUrl(`${API_BASE}/core/api/v1/harri_search/search_jobs`);
    const allJobs = [];
    const seenIds = new Set();
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES;

    let start = 0;
    for (let page = 0; page < ctxCap; page++) {
      if (page > 0) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const searchBody = {
        start,
        size: PAGE_SIZE,
        source: 'web',
        brand_level_ids: [brandId],
        sort: ['publish_date'],
        sort_type: 'desc',
        flow: 'CAREER_PORTAL',
      };

      const resp = await fetchJsonWithRetry(ctx, searchUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(searchBody),
        redirect: 'error',
      });

      const hits = typeof resp?.data?.hits === 'number' ? resp.data.hits : null;
      const results = Array.isArray(resp?.data?.results) ? resp.data.results : [];

      for (const r of results) {
        const job = parseHarriJob(r, slug, entry.name);
        if (job && !seenIds.has(job.url)) {
          seenIds.add(job.url);
          allJobs.push(job);
        }
      }

      start += results.length;
      if (results.length === 0 || (hits !== null && allJobs.length >= hits)) {
        break;
      }
    }

    // Step 3: Optional rich detail extraction
    const fetchDetails = entry?.harri?.fetchDetails !== false;
    const detailLimit = entry?.harri?.detailLimit || 25;
    if (fetchDetails) {
      const targets = allJobs.slice(0, detailLimit);
      for (const job of targets) {
        await sleep(INTER_REQUEST_DELAY_MS, ctx);
        // extract id from url: /job/<id>-...
        const idMatch = /\/job\/([0-9]+)/.exec(job.url);
        if (!idMatch) continue;
        const jobId = idMatch[1];
        try {
          const detailUrl = assertHarriUrl(`${API_BASE}/core-reader/api/v1/profile/job/${jobId}`);
          const detRes = await fetchJsonWithRetry(ctx, detailUrl, {
            headers: { accept: 'application/json' },
            redirect: 'error',
          });
          const j = detRes?.data?.job;
          if (j?.description) {
            job.description = htmlToText(j.description);
          }
          if (Array.isArray(j?.Timing)) {
            const codes = j.Timing.map(t => String(t.code || '').toUpperCase());
            if (codes.includes('FULLY_REMOTE')) {
              job.work_model = 'remote';
            } else if (codes.includes('HYBRID_REMOTE')) {
              job.work_model = 'hybrid';
            }
          }
        } catch {}
      }
    }

    return allJobs;
  },
};
