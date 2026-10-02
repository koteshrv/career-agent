// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Goldman Sachs provider — the public GraphQL API behind higher.gs.com
// (POST, paginated, no auth). Single company on a fixed host, so there is no
// URL to detect: reachable only by an explicit `provider: goldman-sachs`.
//
// Optional `goldman: { location: "India" }` applies the site's own LOCATION
// filter server-side; without it the whole board (~800 roles) is returned.
//
// The list payload's `shortDescription` is a truncated teaser with mojibake in
// some rows, so `description` is left for the JD fetcher.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const API_URL = 'https://api-higher.gs.com/gateway/api/v1/graphql';
const ROLE_URL = 'https://higher.gs.com/roles/';
const PAGE_SIZE = 100; // the site asks for 20; 100 is accepted
const DEFAULT_MAX_PAGES = 50;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 200;

const QUERY = 'query GetRoles($searchQueryInput: RoleSearchQueryInput!) { roleSearch(searchQueryInput: $searchQueryInput) { totalCount items { roleId jobTitle locations { primary state country city } lastPostedDate externalSource { sourceId } } } }';

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function formatLocation(locations) {
  if (!Array.isArray(locations)) return '';
  return [...locations]
    .sort((a, b) => Number(b?.primary === true) - Number(a?.primary === true))
    .map(l => [l?.city, l?.state, l?.country].filter(Boolean).join(', '))
    .filter(Boolean)
    .join(' | ');
}

function buildBody(pageNumber, location) {
  const filters = location
    ? [{ filterCategoryType: 'LOCATION', filters: [{ filter: location, subFilters: [] }] }]
    : [];
  return JSON.stringify({
    operationName: 'GetRoles',
    variables: {
      searchQueryInput: {
        page: { pageSize: PAGE_SIZE, pageNumber },
        sort: { sortStrategy: 'RELEVANCE', sortOrder: 'DESC' },
        filters,
        experiences: ['EARLY_CAREER', 'PROFESSIONAL'],
        searchTerm: '',
      },
    },
    query: QUERY,
  });
}

/**
 * Normalize one GraphQL page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseGoldmanResponse(json, company) {
  if (json == null) return { jobs: [], total: null, rows: 0 };
  const search = json?.data?.roleSearch;
  if (!search || typeof search !== 'object') {
    throw new Error(`goldman-sachs: expected data.roleSearch, got keys [${Object.keys(json?.data ?? json).join(', ')}]`);
  }
  const items = Array.isArray(search.items) ? search.items : [];
  const jobs = [];
  for (const item of items) {
    const title = typeof item?.jobTitle === 'string' ? item.jobTitle.trim() : '';
    const sourceId = item?.externalSource?.sourceId;
    if (!title || sourceId == null || sourceId === '') continue;
    const seg = safeEncodeURIComponent(sourceId);
    if (seg === null) continue;
    jobs.push({
      title,
      url: ROLE_URL + seg,
      company,
      location: formatLocation(item.locations),
      postedAt: toEpochMs(item.lastPostedDate),
    });
  }
  return { jobs, total: typeof search.totalCount === 'number' ? search.totalCount : null, rows: items.length };
}

/** @type {Provider} */
export default {
  id: 'goldman-sachs',

  detect(entry) {
    return entry?.provider === 'goldman-sachs' ? { url: API_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Goldman Sachs';
    const location = typeof entry.goldman?.location === 'string' ? entry.goldman.location.trim() : '';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);

    const jobs = [];
    const seen = new Set();
    let truncated = false;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, API_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: buildBody(page, location),
          redirect: 'error',
        });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 0) throw err;
        console.warn(`⚠️ goldman-sachs: page ${page + 1} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return jobs;
      }

      const parsed = parseGoldmanResponse(json, company);
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      const fetched = (page + 1) * PAGE_SIZE;
      if (parsed.rows < PAGE_SIZE || (parsed.total !== null && fetched >= parsed.total)) break;
      if (page === maxPages - 1 && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ goldman-sachs: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return jobs;
  },
};
