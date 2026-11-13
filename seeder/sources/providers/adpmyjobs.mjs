// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// ADP MyJobs provider — adapts ADP MyJobs career sites (myjobs.adp.com).
// ADP MyJobs is a distinct hosted product from ADP Workforce Now.
// Career portals are addressed by a slug (e.g. 'stellantisexternalcx', 'afcindustries', 'jsmcareers').
//
// Endpoints:
//   Career site discovery (keyless):
//     GET https://myjobs.adp.com/public/staffing/v1/career-site/<slug>
//     -> { orgoid, clientName, name, supportedLanguages }
//   Job requisition listing (requires orgoid header & accept-language):
//     GET https://my.adp.com/myadp_prefix/mycareer/public/staffing/v1/job-requisitions?$top=50&$skip=<skip>
//     Headers: { orgoid: <orgoid>, 'accept-language': <lang> }
//   Job requisition detail (enrichment for jobDescription):
//     GET https://my.adp.com/myadp_prefix/mycareer/public/staffing/v1/job-requisitions/<reqId>
//     Headers: { orgoid: <orgoid>, 'accept-language': <lang> }

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { htmlToText } from './_html-to-text.mjs';

const SLUG_RE = /^[a-z0-9_-]+$/i;
const INTER_REQUEST_DELAY_MS = 250;
const PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 50;
const RETRY_POLICY = { retries: 2, baseDelayMs: 500, maxDelayMs: 3000 };

export function assertAdpMyJobsUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) {
    throw new Error(`adpmyjobs: forbidden url protocol/port: ${url}`);
  }
  const host = u.hostname.toLowerCase();
  if (host !== 'myjobs.adp.com' && host !== 'my.adp.com') {
    throw new Error(`adpmyjobs: forbidden url host: ${u.hostname}`);
  }
  return url;
}

/**
 * Resolves the career site slug from entry.
 * @param {any} entry
 * @returns {string | null}
 */
export function resolveAdpMyJobsBoard(entry) {
  if (entry?.adpmyjobs?.board && typeof entry.adpmyjobs.board === 'string') {
    const b = entry.adpmyjobs.board.trim();
    if (SLUG_RE.test(b)) return b;
  }
  if (typeof entry?.board === 'string') {
    const b = entry.board.trim();
    if (SLUG_RE.test(b)) return b;
  }

  for (const field of [entry?.careers_url, entry?.api, entry?.url]) {
    if (typeof field !== 'string' || !field.trim()) continue;
    try {
      const u = new URL(field.trim());
      if (u.hostname.toLowerCase() === 'myjobs.adp.com') {
        const seg = u.pathname.split('/').filter(Boolean);
        if (seg.length > 0 && seg[0] !== 'public') {
          if (SLUG_RE.test(seg[0])) return seg[0];
        }
      }
    } catch {
      // not a valid URL
    }
  }

  return null;
}

/**
 * Extracts formatted location string from requisitionLocations array.
 * @param {any} req
 * @returns {string}
 */
export function extractLocation(req) {
  const locs = Array.isArray(req?.requisitionLocations) ? req.requisitionLocations : [];
  if (locs.length === 0) return '';
  const a = locs[0]?.address;
  if (!a) return '';
  const city = (a.cityName || '').trim();
  const region = (a.countrySubdivisionLevel1?.longName || a.countrySubdivisionLevel1?.codeValue || '').trim();
  const country = (a.country?.longName || a.country?.codeValue || '').trim();
  return [city, region, country].filter(Boolean).join(', ');
}

/**
 * Parses posting date to epoch ms.
 * @param {any} req
 * @returns {number | undefined}
 */
export function extractPostedAt(req) {
  const val = req?.postingDate;
  if (!val || typeof val !== 'string') return undefined;
  const parsed = Date.parse(val);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Builds public job posting URL.
 * @param {string} board
 * @param {string} reqId
 * @returns {string}
 */
export function buildJobUrl(board, reqId) {
  return `https://myjobs.adp.com/${encodeURIComponent(board)}/cx/job/${encodeURIComponent(reqId)}`;
}

/**
 * Resolves max pages limit.
 * @param {any} entry
 * @param {any} ctx
 * @returns {number}
 */
function resolvePageLimit(entry, ctx) {
  if (ctx && typeof ctx.maxPages === 'number' && ctx.maxPages > 0) {
    return ctx.maxPages;
  }
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return v;
  return DEFAULT_MAX_PAGES;
}

/**
 * Parses provider-specific config.
 * @param {any} entry
 * @returns {{ fetchDetails: boolean, detailLimit: number }}
 */
function parseConfig(entry) {
  const cfg = (entry && entry.adpmyjobs) || {};
  return {
    fetchDetails: cfg.fetchDetails !== false,
    detailLimit: typeof cfg.detailLimit === 'number' && cfg.detailLimit > 0 ? Math.min(cfg.detailLimit, 100) : 25,
  };
}

/** @type {Provider} */
export default {
  id: 'adpmyjobs',

  detect(entry) {
    const board = resolveAdpMyJobsBoard(entry);
    if (!board) return null;
    return { url: `https://myjobs.adp.com/public/staffing/v1/career-site/${board}` };
  },

  async fetch(entry, ctx) {
    const board = resolveAdpMyJobsBoard(entry);
    if (!board) {
      throw new Error(`adpmyjobs: board is empty or cannot be resolved for ${entry?.name || entry?.company || 'entry'}`);
    }

    const siteUrl = assertAdpMyJobsUrl(`https://myjobs.adp.com/public/staffing/v1/career-site/${encodeURIComponent(board)}`);
    const site = await fetchJsonWithRetry(ctx, siteUrl, { redirect: 'error' }, RETRY_POLICY);
    if (!site || typeof site !== 'object' || !site.orgoid) {
      throw new Error(`adpmyjobs: career site ${board} published no orgoid`);
    }

    const orgoid = site.orgoid;
    const companyName = (typeof entry?.company === 'string' && entry.company.trim())
      || (typeof site.clientName === 'string' && site.clientName.trim())
      || (typeof site.name === 'string' && site.name.trim())
      || board;

    const lang = (Array.isArray(site.supportedLanguages) && site.supportedLanguages[0]?.codeValue)
      ? site.supportedLanguages[0].codeValue
      : 'en-US';

    const headers = {
      orgoid,
      'accept-language': lang,
    };

    const pageLimit = resolvePageLimit(entry, ctx);
    const jobs = [];
    const seen = new Set();
    let skip = 0;
    let totalCount = null;

    for (let page = 0; page < pageLimit; page++) {
      if (page > 0) await sleep(INTER_REQUEST_DELAY_MS, ctx);
      const listUrl = assertAdpMyJobsUrl(
        `https://my.adp.com/myadp_prefix/mycareer/public/staffing/v1/job-requisitions?$top=${PAGE_SIZE}&$skip=${skip}`
      );
      const resp = await fetchJsonWithRetry(ctx, listUrl, { headers, redirect: 'error' }, RETRY_POLICY);

      if (!resp || typeof resp !== 'object' || !Array.isArray(resp.jobRequisitions)) {
        if (page === 0) {
          throw new Error(`adpmyjobs: unrecognized job-requisitions response for ${board}`);
        }
        break;
      }

      if (typeof resp.count === 'number') totalCount = resp.count;
      const reqs = resp.jobRequisitions;
      if (reqs.length === 0) break;

      let fresh = 0;
      for (const r of reqs) {
        if (!r || typeof r !== 'object') continue;
        const reqId = typeof r.reqId === 'string' ? r.reqId.trim() : '';
        const title = typeof r.jobTitle === 'string' ? r.jobTitle.trim() : '';
        if (!reqId || !title) continue;
        if (seen.has(reqId)) continue;
        seen.add(reqId);
        fresh++;

        /** @type {any} */
        const job = {
          title,
          url: buildJobUrl(board, reqId),
          company: companyName,
          location: extractLocation(r),
          _reqId: reqId,
        };

        const postedAt = extractPostedAt(r);
        if (postedAt !== undefined) job.postedAt = postedAt;

        if (r.jobDescription) {
          const desc = htmlToText(r.jobDescription);
          if (desc) job.description = desc;
        }

        jobs.push(job);
      }

      if (fresh === 0) break;
      skip += reqs.length;
      if (totalCount !== null && skip >= totalCount) break;
      if (reqs.length < PAGE_SIZE) break;
    }

    const { fetchDetails, detailLimit } = parseConfig(entry);
    const probing = ctx?.maxPages !== undefined && ctx?.maxPages !== Infinity;

    if (fetchDetails && !probing) {
      const targets = jobs.slice(0, detailLimit);
      for (const target of targets) {
        if (target.description) continue;
        await sleep(INTER_REQUEST_DELAY_MS, ctx);
        try {
          const detailUrl = assertAdpMyJobsUrl(
            `https://my.adp.com/myadp_prefix/mycareer/public/staffing/v1/job-requisitions/${encodeURIComponent(target._reqId)}`
          );
          const detailResp = await fetchJsonWithRetry(ctx, detailUrl, { headers, redirect: 'error' }, RETRY_POLICY);
          const d = detailResp?.jobRequisitions?.[0];
          if (d?.jobDescription) {
            const desc = htmlToText(d.jobDescription);
            if (desc) target.description = desc;
          }
        } catch {
          // Detail fetch is optional enrichment
        }
      }
    }

    return jobs.map(({ _reqId, ...job }) => job);
  },
};
