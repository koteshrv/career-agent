// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Paycom provider — adapts Paycom's ATS career portals.
// Each portal is accessed via a 32-hex client key at:
//   https://www.paycomonline.net/v4/ats/web.php/portal/<clientKey>/...
//
// The SSR portal shell embeds a per-portal session JWT (`sessionJWT`) and regional
// Mantle service host (`portal-applicant-tracking.<region>.paycomonline.net`).
// With that JWT as Authorization header, the Mantle API lists postings via:
//   POST <mantle>/api/ats/job-posting-previews/search (paginated skip/take)
// Employer name comes from:
//   GET <mantle>/api/ats/company-name

import { fetchTextWithRetry, fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const PORTAL_BASE = 'https://www.paycomonline.net/v4/ats/web.php/portal';
const CLIENT_KEY_RE = /^[a-f0-9]{32}$/i;
const MANTLE_HOST_RE = /^portal-applicant-tracking\.[a-z0-9-]+\.paycomonline\.net$/i;
const NO_SUCH_BOARD = 'Job board does not exist';
const PAGE_SIZE = 50;
const MAX_PAGES = 50;
const INTER_REQUEST_DELAY_MS = 500;

export function assertPaycomUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error(`paycom: forbidden url protocol/port: ${url}`);
  const host = u.hostname.toLowerCase();
  if (host !== 'www.paycomonline.net' && !MANTLE_HOST_RE.test(host)) {
    throw new Error(`paycom: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves 32-hex clientKey from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolvePaycomClientKey(entry) {
  if (entry?.paycom?.clientKey && CLIENT_KEY_RE.test(String(entry.paycom.clientKey))) {
    return String(entry.paycom.clientKey).trim();
  }
  if (typeof entry?.board === 'string' && CLIENT_KEY_RE.test(entry.board.trim())) {
    return entry.board.trim();
  }
  const urlStr = entry?.careers_url || entry?.url || entry?.api;
  if (typeof urlStr === 'string') {
    try {
      const u = new URL(urlStr);
      if (u.hostname.toLowerCase().endsWith('paycomonline.net')) {
        const portalMatch = /\/portal\/([a-f0-9]{32})/i.exec(u.pathname);
        if (portalMatch) return portalMatch[1];
        const ck = u.searchParams.get('clientkey');
        if (ck && CLIENT_KEY_RE.test(ck.trim())) return ck.trim();
      }
    } catch {}
  }
  return null;
}

export function extractSessionJWT(pageHtml) {
  if (typeof pageHtml !== 'string') return null;
  const m = /"sessionJWT"\s*:\s*"([^"]+)"/.exec(pageHtml);
  return m ? m[1] : null;
}

export function extractMantleHost(pageHtml) {
  if (typeof pageHtml !== 'string') return null;
  const m = /portal-applicant-tracking\.[a-z0-9-]+\.paycomonline\.net/i.exec(pageHtml);
  return m ? `https://${m[0].toLowerCase()}` : null;
}

function mapEmploymentType(type) {
  if (!type) return undefined;
  const s = String(type).toLowerCase();
  if (s.includes('full')) return 'full_time';
  if (s.includes('part')) return 'part_time';
  if (s.includes('contract')) return 'contract';
  if (s.includes('intern') || s.includes('temp')) return 'internship';
  return undefined;
}

/**
 * Parses preview rows into Job objects.
 * @param {any[]} previews
 * @param {string} company
 * @param {string} clientKey
 * @returns {import('./_types.js').Job[]}
 */
export function parsePaycomPreviews(previews, company, clientKey) {
  if (!Array.isArray(previews)) return [];
  const jobs = [];
  const seen = new Set();

  for (const p of previews) {
    if (!p || p.jobId === undefined || p.jobId === null) continue;
    const jobId = String(p.jobId).trim();
    if (!jobId || seen.has(jobId)) continue;
    seen.add(jobId);

    const safeId = safeEncodeURIComponent(jobId);
    if (safeId === null) continue;

    const title = typeof p.jobTitle === 'string' ? decodeEntities(p.jobTitle).trim() : '';
    if (!title) continue;

    const location = typeof p.locations === 'string' ? decodeEntities(p.locations).trim() : (typeof p.location === 'string' ? decodeEntities(p.location).trim() : '');
    const isRemote = String(p.remoteType || '').toLowerCase() === 'remote' || /remote/i.test(location);

    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${PORTAL_BASE}/${clientKey}/jobs/${safeId}`,
      company,
      location,
      employment_type: mapEmploymentType(p.positionType),
    };

    if (p.description) {
      job.description = htmlToText(p.description);
    }
    if (isRemote) {
      job.work_model = 'remote';
    }

    jobs.push(job);
  }

  return jobs;
}

/** @type {Provider} */
export default {
  id: 'paycom',

  detect(entry) {
    const ck = resolvePaycomClientKey(entry);
    if (!ck) return null;
    return { url: `${PORTAL_BASE}/${ck}/career-page` };
  },

  async fetch(entry, ctx) {
    const clientKey = resolvePaycomClientKey(entry);
    if (!clientKey) {
      throw new Error(`paycom: cannot derive 32-hex clientKey for ${entry.name} — provide board "<32-hex>" or careers_url containing /portal/<32-hex>`);
    }

    // Step 1: Bootstrap page to retrieve session JWT and regional Mantle host
    const bootstrapUrl = assertPaycomUrl(`${PORTAL_BASE}/${clientKey}/jobs/1`);
    const pageHtml = await fetchTextWithRetry(ctx, bootstrapUrl, {
      headers: { accept: 'text/html' },
      redirect: 'error',
    });

    if (pageHtml.includes(NO_SUCH_BOARD)) {
      throw new Error(`paycom: board "${clientKey}" does not exist or is unavailable`);
    }

    const jwt = extractSessionJWT(pageHtml);
    const mantleHost = extractMantleHost(pageHtml);
    if (!jwt || !mantleHost) {
      throw new Error(`paycom: board "${clientKey}": unable to extract session JWT or Mantle host from portal page`);
    }

    assertPaycomUrl(`${mantleHost}/api/ats/company-name`);

    const authHeaders = {
      Authorization: jwt,
      Locale: 'en-US',
      'Content-Type': 'application/json',
      accept: 'application/json',
    };

    // Step 2: Resolve company name if available
    let companyName = entry.name;
    try {
      const compRes = await fetchJsonWithRetry(ctx, `${mantleHost}/api/ats/company-name`, {
        headers: authHeaders,
        redirect: 'error',
      });
      if (compRes?.companyName && typeof compRes.companyName === 'string') {
        companyName = compRes.companyName.trim();
      }
    } catch {}

    // Step 3: Page through search previews
    const allJobs = [];
    const seenIds = new Set();
    const searchUrl = assertPaycomUrl(`${mantleHost}/api/ats/job-posting-previews/search`);

    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : MAX_PAGES;

    for (let page = 0; page < ctxCap; page++) {
      if (page > 0) await sleep(INTER_REQUEST_DELAY_MS, ctx);

      const searchBody = {
        skip: page * PAGE_SIZE,
        take: PAGE_SIZE,
        filtersForQuery: {
          distanceFrom: 0,
          workEnvironments: [],
          positionTypes: [],
          educationLevels: [],
          categories: [],
          travelTypes: [],
          shiftTypes: [],
          otherFilters: [],
          keywordSearchText: '',
          location: '',
          sortOption: '',
        },
      };

      const resp = await fetchJsonWithRetry(ctx, searchUrl, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(searchBody),
        redirect: 'error',
      });

      const count = typeof resp?.jobPostingPreviewsCount === 'number' ? resp.jobPostingPreviewsCount : null;
      const previews = Array.isArray(resp?.jobPostingPreviews) ? resp.jobPostingPreviews : [];

      const pageJobs = parsePaycomPreviews(previews, companyName, clientKey);
      for (const job of pageJobs) {
        if (!seenIds.has(job.url)) {
          seenIds.add(job.url);
          allJobs.push(job);
        }
      }

      if (count !== null && allJobs.length >= count) break;
      if (previews.length === 0) break;
    }

    // Step 4: Optional rich detail extraction
    const fetchDetails = entry?.paycom?.fetchDetails === true;
    const detailLimit = entry?.paycom?.detailLimit || 25;
    if (fetchDetails) {
      const targets = allJobs.slice(0, detailLimit);
      for (const job of targets) {
        await sleep(INTER_REQUEST_DELAY_MS, ctx);
        const jobId = job.url.split('/').pop();
        if (!jobId) continue;
        try {
          const detRes = await fetchJsonWithRetry(ctx, `${mantleHost}/api/ats/job-postings/${jobId}`, {
            headers: authHeaders,
            redirect: 'error',
          });
          const jp = detRes?.jobPosting;
          if (jp?.description) {
            job.description = htmlToText(jp.description);
          }
        } catch {}
      }
    }

    return allJobs;
  },
};
