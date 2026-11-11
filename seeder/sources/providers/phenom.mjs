// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry } from './_http.mjs';
// Titles arrive HTML-escaped, so the tag strip below is not enough on its own:
// an undecoded "R&amp;D Engineer" fails the user's own title_filter positive
// "r&d" and is silently dropped, and a negative like "sales & marketing" never
// vetoes "Sales &amp; Marketing Lead". Shared decoder, same as softgarden and
// radancy (#2487, #2921).
import { decodeEntities } from './_html-entities.mjs';
import { report, sliceCrawl, slicingConfig } from './_slicing.mjs';

// Phenom People provider — the "CareerConnect" career sites many large
// enterprises run (branded domains like careers.exampleco.com). The search
// SPA talks to a public, no-auth JSON widget endpoint on the BRANDED host:
//
//   POST {origin}/widgets
//   Content-Type: application/json
//   {"lang":"en_global","country":"global","ddoKey":"refineSearch",
//    "pageName":"search-results","siteType":"external","jobs":true,"counts":true,
//    "from":0,"size":100,"keywords":"","selected_fields":{…facet filters…},
//    "all_fields":["category","country","city"], …}
//   → {"refineSearch":{"status":200,"totalHits":N,
//        "data":{"jobs":[{"jobId":"98098","title":…,"city":…,"state":…,
//          "country":…,"location":…,"postedDate":"…ISO…","applyUrl":…}]}}}
//
// `from` is a 0-based offset; `size` up to 100/page (verified). The public job
// page the SPA links to is {origin}/{urlPrefix}/job/{jobId}/{slug} — the slug is
// cosmetic (Phenom keys on jobId; a stub slug resolves the same posting), so we
// slugify the title. applyUrl points at the downstream ATS (tenant-specific,
// observed live) and is NOT the public listing, so we don't use it as the
// job URL.
//
// Facets use human-readable values here (unlike CSOD/beesite numeric codes):
// selected_fields:{"country":["Germany"]} narrows to the DACH set. A portals
// entry configures the tenant via a `phenom:` block:
//   phenom:
//     lang: en_global        # widget locale (default en_global)
//     country: global        # widget country scope (default global)
//     urlPrefix: global/en   # public job-page path prefix (default global/en)
//     selectedFields: { country: ["Germany"] }   # optional facet filter
//     basePath: careers/job-search   # only when the site is mounted under a
//                                    # path (Virtusa): widgets live at
//                                    # {origin}/{basePath}/widgets and job pages
//                                    # at {origin}/{basePath}/{urlPrefix}/job/…
//
// No auto-detection: every tenant we've found (Marsh McLennan, Baker Hughes,
// Omnicable, KCE, ...) permanently 301-redirects its legacy
// <tenant>.phenompeople.com host to its own branded domain, and this
// provider's fetch() uses `redirect: 'error'` (never follows a redirect), so
// even matching that legacy host would still fail to fetch. There is no
// known live tenant reachable via a phenompeople.com URL. Always wire a
// tenant with an explicit `provider: phenom` + `careers_url` pointed at its
// branded origin (the /widgets endpoint lives on that same origin, so no
// separate `api:` is needed).

const PAGE_SIZE = 100; // max the widget serves per page (verified)

// Safety cap on pagination — applied regardless of what the widget reports as
// `totalHits`, so a misbehaving API can't drive this into fetching an
// unbounded number of pages. Override with `max_pages` on the portal entry
// for a tenant that genuinely exceeds it (mirrors providers/workday.mjs).
const DEFAULT_MAX_PAGES = 20; // 20*100 = 2,000 postings
// Hard ceiling even for an explicit override. 300 pages (30,000 postings) is
// an arbitrary 15x default headroom multiplier, NOT verified against any
// confirmed large Phenom tenant — unlike workday.mjs's identical 30,000
// figure, which is backed by three named, verified tenants (dollartree
// 23,609; oreillyauto 17,061; cvshealth ~16,800). The only Phenom tenant
// actually measured here is Allianz (~1,900), already well within
// DEFAULT_MAX_PAGES above; workday's retail/pharmacy chains post per-store
// listings at a scale nothing in this codebase's Phenom deployments (branded
// corporate HQ career sites) has been shown to reach. Revisit if a real
// tenant is found sitting near this ceiling.
const MAX_PAGES_CAP = 300;

const MAX_PASSES = 8; // sweeps of one query when paging drops rows (see pullQuery)
const PAGE_DELAY_MS = 150; // polite pacing between page requests

// The widget is an Elasticsearch front; past its 10,000-result window a query
// is sliced by the country / city aggregations it returns (see phenomFacets).
// Without a max_pages on the entry the page count comes from totalHits, so the
// old 20-page default no longer cuts a large board at 2,000.
const SLICING = slicingConfig('phenom');
export const PHENOM_WINDOW = SLICING.cap;

/**
 * The aggregations one refineSearch response returns, as slicing facets:
 * [{field: "country", value: {"India": 305, ...}}, ...] (live, Cisco 2026-10).
 * @returns {import('./_slicing.mjs').Facet[]}
 */
export function phenomFacets(json) {
  const aggs = json?.refineSearch?.data?.aggregations;
  return (Array.isArray(aggs) ? aggs : [])
    .filter((a) => (a?.field === 'country' || a?.field === 'city') && a.value && typeof a.value === 'object')
    .map((a) => ({
      dim: a.field,
      exclusive: false,
      values: Object.entries(a.value).filter(([, n]) => typeof n === 'number').map(([id, count]) => ({ id, count })),
    }));
}

/** @param {import('./_types.js').PortalEntry} entry */
export function resolveConfig(entry) {
  const raw = entry.api || entry.careers_url || '';
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const block = entry.phenom && typeof entry.phenom === 'object' ? entry.phenom : {};
  const basePath = String(block.basePath || '').replace(/^\/+|\/+$/g, '');
  const base = basePath ? `${u.origin}/${basePath}` : u.origin;
  const urlPrefix = String(block.urlPrefix || 'global/en').replace(/^\/+|\/+$/g, '');
  return {
    origin: base,
    widgetsApi: `${base}/widgets`,
    lang: typeof block.lang === 'string' ? block.lang : 'en_global',
    country: typeof block.country === 'string' ? block.country : 'global',
    urlPrefix,
    selectedFields: block.selectedFields && typeof block.selectedFields === 'object' ? block.selectedFields : {},
  };
}

// Slugify a title the way Phenom builds the cosmetic job-page slug: keep
// alphanumerics, collapse every other run to a single hyphen, trim hyphens.
/** @param {string} title */
export function slugify(title) {
  return String(title)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip combining marks (ü→u, é→e)
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'job';
}

// Phenom postedDate is an ISO-8601 instant ("2026-05-07T18:25:30.000+0000").
/** @param {unknown} raw @returns {number | undefined} */
export function parsePhenomDate(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : undefined;
}

// The widget returns a flat "City, State, Country" via several fields; prefer
// the explicit `location`, else assemble from city/state/country. Strips markup
// and collapses whitespace.
/** @param {any} job @returns {string} */
export function jobLocation(job) {
  const direct = decodeEntities(String(job?.location || job?.cityStateCountry || job?.cityState || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (direct) return direct;
  const parts = [job?.city, job?.state, job?.country].map((p) => String(p || '').trim()).filter(Boolean);
  if (parts.length) return [...new Set(parts)].join(', ');
  // Some tenants (Virtusa) carry only a multi_location array.
  return Array.isArray(job?.multi_location) ? job.multi_location.map((p) => String(p || '').trim()).filter(Boolean).join(' | ') : '';
}

/**
 * Map one refineSearch response to {total, rows}. A record without a jobId or a
 * title is skipped (no stable dedup key / no meaningful listing).
 * @param {any} json @param {{origin:string, urlPrefix:string}} cfg
 */
export function parseRefineSearch(json, cfg) {
  const rs = json?.refineSearch;
  const total = typeof rs?.totalHits === 'number' ? rs.totalHits : null;
  const list = Array.isArray(rs?.data?.jobs) ? rs.data.jobs : [];
  const rows = [];
  for (const job of list) {
    if (!job || typeof job !== 'object') continue;
    const id = job.jobId != null ? String(job.jobId) : '';
    const title = decodeEntities(String(job.title || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!id || !title) continue;
    rows.push({
      id,
      title,
      url: `${cfg.origin}/${cfg.urlPrefix}/job/${encodeURIComponent(id)}/${slugify(title)}`,
      location: jobLocation(job),
      postedAt: parsePhenomDate(job.postedDate || job.dateCreated),
    });
  }
  return { total, rows };
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
export function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'phenom',

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`phenom: cannot resolve origin for ${entry.name}`);

    const wait = (ms) => (ctx.sleep ? ctx.sleep(ms) : new Promise((r) => setTimeout(r, ms)));
    const entryPages = Number.isInteger(entry?.max_pages) && entry.max_pages > 0 ? resolveMaxPages(entry) : null;
    // Honor a context page cap — verify-portals' liveness probe sets
    // `ctx.maxPages: 1` so it only needs to know a board is live, not its
    // full count (mirrors providers/workday.mjs). No effect on real scans,
    // which don't set ctx.maxPages.
    const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    let paced = false;

    const request = async (from, selected, sortBy = '') => {
      if (paced) await wait(PAGE_DELAY_MS);
      paced = true;
      // Retries transient failures (429/5xx/timeout) with backoff before
      // giving up on the page.
      return fetchJsonWithRetry(ctx, cfg.widgetsApi, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          lang: cfg.lang,
          deviceType: 'desktop',
          country: cfg.country,
          pageName: 'search-results',
          ddoKey: 'refineSearch',
          sortBy,
          subsearch: '',
          from,
          jobs: true,
          counts: true,
          all_fields: ['category', 'country', 'city'],
          size: PAGE_SIZE,
          clearAll: false,
          jdsource: 'facets',
          isSliderEnable: false,
          pageId: 'page10',
          siteType: 'external',
          keywords: '',
          global: cfg.country === 'global',
          selected_fields: selected,
          locationData: {},
        }),
      });
    };

    /** Page one query (selected_fields) to its end, from its fetched first page. */
    const pullQuery = async (selected, first) => {
      const jobs = [];
      const seen = new Set();
      let total = null;
      let pages = Math.min(entryPages ?? MAX_PAGES_CAP, ctxCap);
      // Why pagination stopped. 'complete' means the widget ran out of fresh
      // rows on its own; a fetch failure keeps whatever was collected.
      let stopReason = 'complete';
      let page = 0;
      // The widget's deep paging is unstable: rows tie on score, so the same jobId can come back on two
      // pages while another is skipped (Cisco: 1,285 unique of 1,460 hits in one sweep). A sweep that
      // ends short of totalHits is repeated (alternating the sort) and merged until the total is
      // reached or a sweep adds nothing: Cisco 1,460/1,460 in 4 sweeps.
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        const before = jobs.length;
        for (page = 0; page < pages; page++) {
          let json = page === 0 && pass === 0 ? first : null;
          if (!json) {
            try {
              json = await request(page * PAGE_SIZE, selected, pass % 2 ? 'Most recent' : '');
            } catch (err) {
              // Only reached past page 0 of the first sweep (a first-page failure propagates, so a
              // dead or hard-blocked tenant is a failure, not "zero postings").
              // Logged, so a rate-limit/WAF block on page N is distinguishable
              // from a tenant that genuinely only has N*PAGE_SIZE postings.
              const jobsSummary = `${jobs.length}${total !== null ? ` of ${total}` : ''} jobs`;
              console.error(`⚠️  phenom: ${entry.name} truncated at page ${page + 1} of ${pages} (${jobsSummary}): ${err.message}`);
              stopReason = 'fetch-error';
              break;
            }
          }
          const { total: pageTotal, rows } = parseRefineSearch(json, cfg);
          if (total === null && pageTotal !== null) {
            total = pageTotal;
            // Derive the page count from the reported total, inside the window.
            if (entryPages === null) pages = Math.min(Math.ceil(Math.min(total, PHENOM_WINDOW) / PAGE_SIZE), MAX_PAGES_CAP, ctxCap);
          }
          if (rows.length === 0) break;

          let fresh = 0;
          for (const row of rows) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            fresh++;
            const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
            if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
            jobs.push(job);
          }
          if (fresh === 0 && pass === 0) break; // server ignored `from` (or we've looped)
          if (total !== null && (page + 1) * PAGE_SIZE >= total) break;
        }
        if (stopReason !== 'complete' || ctxCap !== Infinity || total === null || total > PHENOM_WINDOW
          || jobs.length >= total || jobs.length === before) break;
      }
      if (stopReason === 'complete' && page === pages && pages < ctxCap && (total === null || jobs.length < total)) stopReason = 'cap';
      if (stopReason === 'cap') {
        const jobsSummary = `${jobs.length}${total !== null ? ` of ${total}` : ''} jobs`;
        console.error(`⚠️  phenom: ${entry.name} truncated at ${pages} pages (${jobsSummary})${entryPages ? ' — raise max_pages on this entry for more' : ''}`);
      }
      return report(jobs, { total, truncated: stopReason !== 'complete' });
    };

    if (ctxCap !== Infinity) return pullQuery(cfg.selectedFields, await request(0, cfg.selectedFields));
    return sliceCrawl({
      name: `phenom: ${entry.name}`,
      cap: PHENOM_WINDOW,
      order: SLICING.order,
      probe: async (filters) => {
        const selected = { ...cfg.selectedFields, ...Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, [v]])) };
        const json = await request(0, selected);
        return { total: parseRefineSearch(json, cfg).total, facets: phenomFacets(json), json, selected };
      },
      fetchAll: (filters, probed) => pullQuery(probed.selected, probed.json),
    });
  },
};
