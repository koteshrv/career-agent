// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Spire.AI (spire2grow) provider — the public JSON API behind a Spire career
// portal (a Flutter canvas app, nothing scrapeable in the DOM). Multi-tenant:
// every portal talks to io.spire2grow.com and differs only by a `workspaceid`
// header, which the API itself resolves from the portal host.
//
// Entry keys: `careers_url` — the tenant's portal (e.g.
// https://jobs.example.com/jobs); only its host is used. Portals sit on
// branded domains, so there is no URL to detect: reachable only by an explicit
// `provider: spire2grow` (tracked_companies).
//
// Each row also carries a `recruiter` object (name, email). It is never read.

import { fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { htmlToText } from './_html-to-text.mjs';

const API_BASE = 'https://io.spire2grow.com/ies/v1/p';
const PAGE_SIZE = 50; // the portal asks for 6; 50 is accepted
const DEFAULT_MAX_PAGES = 40;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;
const WORKSPACE_ID_RE = /^[\w-]{1,100}$/;

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** The portal origin from `careers_url`; throws before any request on a bad one. */
function portalOrigin(entry) {
  let url;
  try {
    url = new URL(entry?.careers_url);
  } catch {
    throw new Error(`spire2grow: careers_url must be the portal URL, got ${JSON.stringify(entry?.careers_url)}`);
  }
  if (url.protocol !== 'https:') throw new Error(`spire2grow: careers_url must be https, got ${url.protocol}`);
  return url;
}

function formatLocation(locations) {
  if (!Array.isArray(locations)) return '';
  return locations
    .map(l => (typeof l?.fqLocationName === 'string' && l.fqLocationName.trim())
      || [l?.city, l?.state, l?.country].filter(Boolean).join(', '))
    .filter(Boolean)
    .join(' | ');
}

/**
 * Normalize one search page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {string} origin - portal origin, e.g. https://jobs.example.com
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseSpireResponse(json, company, origin) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  const entities = json.entities;
  if (entities == null && (Object.keys(json).length === 0 || 'entities' in json)) return { jobs: [], total: null, rows: 0 };
  if (!Array.isArray(entities)) {
    throw new Error(`spire2grow: expected entities[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const jobs = [];
  for (const item of entities) {
    const title = typeof item?.jobTitle === 'string' ? item.jobTitle.trim() : '';
    const id = item?.displayId;
    if (!title || id == null || id === '') continue;
    const seg = safeEncodeURIComponent(id);
    if (seg === null) continue;
    const startDate = item.jobPosting?.startDate;
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${origin}/jobs/${seg}`,
      company,
      location: formatLocation(item.jobLocation),
      postedAt: Number.isFinite(startDate) && startDate > 0 ? startDate : undefined,
    };
    const description = htmlToText(item.jobDescription);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: typeof json.total === 'number' ? json.total : null, rows: entities.length };
}

/** @type {Provider} */
export default {
  id: 'spire2grow',

  detect(entry) {
    return entry?.provider === 'spire2grow' ? { url: API_BASE } : null;
  },

  async fetch(entry, ctx) {
    const portal = portalOrigin(entry);
    const company = entry.name || portal.hostname;
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const workspaceId = String(await fetchTextWithRetry(
      ctx,
      `${API_BASE}/workspaceId?domain=${encodeURIComponent(portal.hostname)}`,
      { redirect: 'error' },
    )).trim();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new Error(`spire2grow: no workspace id for ${portal.hostname} (got ${JSON.stringify(workspaceId.slice(0, 80))})`);
    }

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(
          ctx,
          `${API_BASE}/requisition/_search?page=${page}&size=${PAGE_SIZE}&selectedSortOrder=desc&selectedSortField=postedOn`,
          { headers: { workspaceid: workspaceId, accept: 'application/json' }, redirect: 'error' },
        );
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) throw err;
        console.warn(`⚠️ spire2grow: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseSpireResponse(json, company, portal.origin);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      if (parsed.rows < PAGE_SIZE || (parsed.total !== null && page * PAGE_SIZE >= parsed.total)) break;
      if (page === maxPages && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ spire2grow: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
