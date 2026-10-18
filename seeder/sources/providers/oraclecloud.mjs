// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Oracle Recruiting Cloud (ORC) / Fusion Candidate Experience provider — hits
// the public recruitingCEJobRequisitions REST API (zero-auth, GET). Large
// employers (JPMorgan Chase, Oracle, BNY Mellon, American Express, Honeywell, …)
// run their careers site on ORC.
//
// Host patterns (per-tenant, dynamic):
//   <tenant>.fa.oraclecloud.com
//   <tenant>.fa.<region>.oraclecloud.com   (e.g. us2)
//   <tenant>.fa.ocs.oraclecloud.com
//   ...and the same three shapes on the numbered apex `oraclecloud<NN>.com`
//   that Oracle issues to newer tenants (observed live: a Fusion board on
//   `<tenant>.fa.ocs.oraclecloud26.com` whose unnumbered `oraclecloud.com`
//   sibling host does not resolve at all).
//
// The numeric suffix is BOUNDED (1-99), not open-ended: this regex exists to
// PIN the host before every fetch, so it enumerates a finite apex family and
// never degrades into `oraclecloud<anything>.com`.
//
// Career page URL:
//   https://<host>/hcmUI/CandidateExperience/<lang>/sites/<siteNumber>/jobs
//   siteNumber is the segment after `sites/` (usually CX_1, CX_1002, …; default CX_1).
//
// JSON API (GET, zero-auth, no token/cookie):
//   https://<host>/hcmRestApi/resources/latest/recruitingCEJobRequisitions
//   ?onlyData=true
//   &expand=requisitionList.workLocation,requisitionList.secondaryLocations
//   &finder=findReqs;siteNumber=<site>,facetsList=...,limit=<n>,sortBy=POSTING_DATES_DESC,offset=<n>
//   &limit=<n>&offset=<n>   (set in BOTH finder and top-level — some tenants only honor one)
//   Optional: locationId=<numericId> (some tenants, e.g. BNY/Amex, need it to scope results).
//   The `expand` is REQUIRED: without it the API returns TotalJobsCount but an
//   empty/absent requisitionList (verified live against JPMC).
//   Response: items[0].requisitionList[] (jobs), items[0].TotalJobsCount (total),
//   top-level hasMore. Per item: Id, Title, PostedDate, PrimaryLocation,
//   WorkplaceTypeCode, ShortDescriptionStr, and (sometimes) ExternalURL.
//
// Known limitation: some tenants front the API with a WAF (e.g. Imperva) that
// 403s datacenter/cloud egress IPs. That's an environment/IP issue, not a
// provider bug — the same request succeeds from a residential IP. A browser-like
// User-Agent is sent to reduce (not eliminate) WAF friction.

import { decodeEntities } from './_html-entities.mjs';
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from './_http.mjs';
import { report, sliceCrawl, slicingConfig } from './_slicing.mjs';

// `oraclecloud(?:[1-9][0-9]?)?` = oraclecloud.com plus oraclecloud1.com …
// oraclecloud99.com. No leading zero, at most two digits — a bounded family,
// so this stays a host pin and never becomes a wildcard apex match.
const ORACLE_HOST_RE = /^[a-z0-9-]+\.fa\.(?:[a-z0-9-]+\.)?(?:ocs\.)?oraclecloud(?:[1-9][0-9]?)?\.com$/i;

// Some tenants front the same Oracle HCM app on their own vanity host, which the
// pattern above cannot express. Each is listed EXACTLY and verified by hand, so
// this stays a finite pin: a providers.json entry still cannot aim the module at
// an arbitrary host.
const ORACLE_VANITY_HOSTS = new Set([
  'enterpriseplatform.dell.com',  // Dell — Oracle HCM, site "careers"
]);

function isTrustedOracleHost(hostname) {
  const h = hostname.toLowerCase();
  return ORACLE_HOST_RE.test(h) || ORACLE_VANITY_HOSTS.has(h);
}

const PAGE_SIZE = 200;
const MAX_PAGES = 25;             // page cap when the API reports no total (it walks to an empty page)
const MAX_PAGES_CAP = 150;        // hard ceiling even for an entry override (~30,000 jobs)
// The API serves offsets below 10,000 only: on Kotak (16,455 postings, live
// 2026-10) offset 10000 returns an empty list and TotalJobsCount 0, which is
// why Kotak stopped at exactly 10,000 rows. The same query sorted ascending
// reaches the other end, but not as an exact mirror (ties on posting date,
// and more): reading 10,000 from each end of Kotak's whole board gave 15,395
// of 16,455. So a query at the window is first sliced by a facet that covers
// it exactly (posting-date buckets on Kotak: 10,879 + 5,579); only a slice
// with no such facet left is read from both ends, a full window each, and
// flagged truncated when that still misses more than 2%.
const SLICING = slicingConfig('oraclecloud');
export const ORACLE_WINDOW = SLICING.cap;
const SORT_DESC = 'POSTING_DATES_DESC';
const SORT_ASC = 'POSTING_DATES_ASC';
// Finder parameter that selects one value of each facet a probe can split on.
const FACET_PARAMS = {
  POSTING_DATES: 'selectedPostingDatesFacet',
  LOCATIONS: 'selectedLocationsFacet',
  CATEGORIES: 'selectedCategoriesFacet',
};
// A 200-row page takes ~3 s, so a large board (Kotak: 16,000+ postings, 81
// pages) cannot be walked one page at a time inside the caller's 300 s
// timeout. After page 0 reports the total, pages are fetched a few at a time.
const CONCURRENCY = 3;
const TIME_BUDGET_MS = 240_000;
const RETRY_POLICY = { retries: 3 };
const INTER_PAGE_DELAY_MS = 150;  // WAF-aware spacing between same-host pages

// facetsList is a fixed constant on the finder; %3B is the encoded ';' separator.
const FACETS_LIST = 'LOCATIONS%3BWORK_LOCATIONS%3BWORKPLACE_TYPES%3BTITLES%3BCATEGORIES%3BORGANIZATIONS%3BPOSTING_DATES%3BFLEX_FIELDS';

/** @param {string} url */
function assertOracleUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`oraclecloud: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`oraclecloud: URL must use HTTPS: ${url}`);
  if (!isTrustedOracleHost(parsed.hostname)) {
    throw new Error(`oraclecloud: untrusted hostname "${parsed.hostname}" — must match *.fa[.<region>][.ocs].oraclecloud[1-99].com or be a listed vanity host`);
  }
  return url;
}

// NaN-safe Date.parse — `|| undefined` would also coerce a valid epoch 0.
// (copied from greenhouse.mjs)
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function sleep(ms, ctx) {
  if (typeof ctx?.sleep === 'function') return ctx.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve ORC coordinates from a portal entry. `entry.api` takes precedence
 * over `entry.careers_url` (mirrors greenhouse/ashby/smartrecruiters) so a
 * branded careers page can stay as careers_url while the ORC host/site is
 * pinned via api:. Honors optional `entry.siteNumber` / `entry.locationId`.
 *
 * @param {import('./_types.js').PortalEntry & {siteNumber?:string, locationId?:string|number}} entry
 * @returns {{host:string, lang:string, siteNumber:string, locationId:(string|null)}|null}
 */
export function resolveSite(entry) {
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw) continue;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    if (!isTrustedOracleHost(parsed.hostname)) continue;

    const segs = parsed.pathname.split('/').filter(Boolean);
    // Path shape: /hcmUI/CandidateExperience/<lang>/sites/<siteNumber>/...
    const ceIdx = segs.findIndex((s) => s === 'CandidateExperience');
    const lang = ceIdx !== -1 && segs[ceIdx + 1] ? segs[ceIdx + 1] : 'en';
    const sitesIdx = segs.indexOf('sites');
    const siteFromUrl = sitesIdx !== -1 && segs[sitesIdx + 1] ? segs[sitesIdx + 1] : null;

    const overrideSite = typeof entry.siteNumber === 'string' && entry.siteNumber ? entry.siteNumber : null;
    const siteNumber = overrideSite || siteFromUrl || 'CX_1';
    const locationId = entry.locationId != null && `${entry.locationId}` !== ''
      ? `${entry.locationId}`
      : null;

    return { host: parsed.hostname, lang, siteNumber, locationId };
  }
  return null;
}

/**
 * Build the requisitions API URL. Params are set in BOTH the finder segment
 * and top-level (some tenants only honor one). facetsList uses %3B-encoded ';'.
 *
 * @param {{host:string, siteNumber:string, locationId?:(string|null)}} site
 * @param {number} offset
 * @param {number} limit
 */
export function buildApiUrl(site, offset = 0, limit = PAGE_SIZE, { sort = SORT_DESC, facets = {} } = {}) {
  // Finder grammar: `findReqs;key=val,key=val,...` — a ';' after the finder
  // name, then comma-separated key/value pairs. (A comma after findReqs 400s.)
  const finderParams = [
    `siteNumber=${site.siteNumber}`,
    `facetsList=${FACETS_LIST}`,
    `limit=${limit}`,
    `sortBy=${sort}`,
    `offset=${offset}`,
  ];
  if (site.locationId) finderParams.push(`locationId=${site.locationId}`);
  for (const [dim, id] of Object.entries(facets)) {
    if (FACET_PARAMS[dim] && /^[\w.-]+$/.test(String(id))) finderParams.push(`${FACET_PARAMS[dim]}=${id}`);
  }
  const finder = `findReqs;${finderParams.join(',')}`;
  const expand = 'requisitionList.workLocation,requisitionList.secondaryLocations';
  return `https://${site.host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions`
    + `?onlyData=true`
    + `&expand=${encodeURIComponent(expand)}`
    + `&finder=${finder}`
    + `&limit=${limit}&offset=${offset}`;
}

/**
 * Build the public posting URL for a requisition Id.
 * @param {{host:string, lang:string, siteNumber:string}} site
 * @param {string} id
 */
export function buildJobUrl(site, id) {
  return `https://${site.host}/hcmUI/CandidateExperience/${site.lang}/sites/${site.siteNumber}/job/${id}`;
}

/**
 * Assemble a location string for a requisition. Prefers PrimaryLocation; else
 * builds from the expanded workLocation object; appends a remote/hybrid hint
 * from WorkplaceTypeCode. Returns "" when nothing is available.
 * @param {any} req
 */
function assembleLocation(req) {
  let base = typeof req.PrimaryLocation === 'string' ? req.PrimaryLocation.trim() : '';
  if (!base && Array.isArray(req.workLocation) && req.workLocation.length) {
    const wl = req.workLocation[0] || {};
    base = [wl.TownOrCity, wl.Region, wl.Country].filter((v) => typeof v === 'string' && v.trim()).join(', ');
  }
  const wt = req.WorkplaceTypeCode;
  const remoteHint = wt === 'ORA_REMOTE' ? 'Remote' : wt === 'ORA_HYBRID' ? 'Hybrid' : '';
  return [base, remoteHint].filter(Boolean).join(' · ');
}

/**
 * Pure normalizer for an ORC requisitions response. Exported for unit tests.
 * Reads items[0].requisitionList[], maps each to the Job shape, drops rows with
 * no resolvable URL. Returns [] for null / {} / non-array / {items:null}.
 *
 * @param {any} json
 * @param {{host:string, lang:string, siteNumber:string}} site
 * @param {string} companyName
 * @returns {Array<{title:string, url:string, company:string, location:string, description?:string, postedAt?:number}>}
 */
export function parseOracleResponse(json, site, companyName) {
  const item = Array.isArray(json?.items) ? json.items[0] : null;
  const list = item && Array.isArray(item.requisitionList) ? item.requisitionList : null;
  if (!list) return [];
  const out = [];
  for (const req of list) {
    if (!req || typeof req !== 'object') continue;
    const id = req.Id != null ? String(req.Id) : (req.RequisitionNumber != null ? String(req.RequisitionNumber) : '');
    const externalUrl = typeof req.ExternalURL === 'string' && req.ExternalURL.trim() ? req.ExternalURL.trim() : '';
    const url = externalUrl || (id ? buildJobUrl(site, id) : '');
    if (!url) continue; // dedup key — drop rows we can't link to
    const job = {
      title: typeof req.Title === 'string' ? req.Title : '',
      url,
      company: companyName,
      location: assembleLocation(req),
    };
    if (typeof req.ShortDescriptionStr === 'string' && req.ShortDescriptionStr.trim()) {
      job.description = decodeEntities(req.ShortDescriptionStr);
    }
    const postedAt = toEpochMs(req.PostedDate);
    if (postedAt !== undefined) job.postedAt = postedAt;
    out.push(job);
  }
  return out;
}

/**
 * The facets a response offers to split a too-large query on. The API lists
 * only the top 10 values of each, so a facet rarely covers the whole board;
 * pickFacet() in _slicing.mjs only splits on one whose counts add up.
 *   POSTING_DATES: "Less than 7 days" sits inside "Less than 30 days", so with
 *     the 30-day bucket present the pair 30 / "Greater than 30" partitions the
 *     board exactly (Kotak: 10,868 + 5,587 = 16,455).
 *   LOCATIONS: hierarchical (India > Maharashtra); an ancestor counting the whole
 *     query is no split and is dropped. Non-exclusive.
 * @param {any} json @param {number|null} total
 * @returns {import('./_slicing.mjs').Facet[]}
 */
export function oracleFacets(json, total) {
  const item = Array.isArray(json?.items) ? json.items[0] : null;
  if (!item) return [];
  const vals = (list) => (Array.isArray(list) ? list : [])
    .filter((v) => v && v.Id != null && typeof v.TotalCount === 'number')
    .map((v) => ({ id: String(v.Id), count: v.TotalCount }));
  let dates = vals(item.postingDatesFacet);
  if (dates.some((v) => v.id === '30')) dates = dates.filter((v) => v.id !== '7');
  const locations = vals(item.locationsFacet).filter((v) => total === null || v.count < total);
  return [
    { dim: 'POSTING_DATES', values: dates, exclusive: true },
    { dim: 'LOCATIONS', values: locations, exclusive: false },
    { dim: 'CATEGORIES', values: vals(item.categoriesFacet), exclusive: true },
  ];
}

/** @type {Provider} */
export default {
  id: 'oraclecloud',

  detect(entry) {
    try {
      const site = resolveSite(entry);
      return site ? { url: buildApiUrl(site, 0, PAGE_SIZE) } : null;
    } catch {
      return null;
    }
  },

  async fetch(entry, ctx) {
    const site = resolveSite(entry);
    if (!site) throw new Error(`oraclecloud: cannot derive API URL for ${entry.name}`);

    // An entry's max_pages bounds each sort direction of each query; without
    // one the page count comes from TotalJobsCount (MAX_PAGES only when the
    // API reports no total).
    const entryPages = Number.isInteger(entry.max_pages) && entry.max_pages > 0
      ? Math.min(entry.max_pages, MAX_PAGES_CAP)
      : null;
    const budgetMs = Number(ctx?.budgetMs) > 0 ? Number(ctx.budgetMs) : TIME_BUDGET_MS;
    const started = Date.now();
    let paced = false;

    const fetchPage = async (page, facets, sort) => {
      if (paced) await sleep(INTER_PAGE_DELAY_MS, ctx);
      paced = true;
      const apiUrl = buildApiUrl(site, page * PAGE_SIZE, PAGE_SIZE, { sort, facets });
      assertOracleUrl(apiUrl); // SSRF guard before every fetch
      return fetchJsonWithRetry(ctx, apiUrl, {
        redirect: 'error',
        headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json' },
      }, RETRY_POLICY);
    };
    const totalOf = (json) => {
      const item = Array.isArray(json?.items) ? json.items[0] : null;
      return item && typeof item.TotalJobsCount === 'number' ? item.TotalJobsCount : null;
    };

    /**
     * Pages [from, to) of one query and sort into `out`, CONCURRENCY at a
     * time once the total is known (one at a time without it: the end is then
     * an empty page, which a batch would overshoot). Returns false when it
     * stopped early (time budget); an empty page ends the walk.
     */
    const walk = async (facets, sort, from, to, out, known) => {
      for (let page = from; page < to;) {
        if (Date.now() - started > budgetMs) {
          console.warn(`⚠️ oraclecloud: ${entry.name} stopped at page ${page} to stay inside the caller's timeout (keeping ${out.length} jobs)`);
          return false;
        }
        const batch = [];
        for (let p = page; p < Math.min(page + (known ? CONCURRENCY : 1), to); p++) batch.push(p);
        const responses = await Promise.all(batch.map((p) => fetchPage(p, facets, sort)));
        for (const json of responses) {
          // NOTE: `hasMore` is unreliable (JPMC sends false on every page) and
          // a SHORT page is not the end (KPMG: 200, 199, 156), so only an
          // empty page or the page count derived from the total stop the walk.
          const rows = parseOracleResponse(json, site, entry.name);
          if (rows.length === 0) return true;
          out.push(...rows);
        }
        page += batch.length;
      }
      return true;
    };

    const probe = async (facets) => {
      const json = await fetchPage(0, facets, SORT_DESC);
      const total = totalOf(json);
      return { total, facets: oracleFacets(json, total), json };
    };

    const fetchAll = async (facets, probed) => {
      const out = parseOracleResponse(probed.json, site, entry.name);
      const total = probed.total;
      if (out.length === 0) return report(out, { total });
      if (total === null) {
        const ok = await walk(facets, SORT_DESC, 1, entryPages ?? MAX_PAGES, out, false);
        return report(out, { total, truncated: !ok });
      }
      const pagesFor = (rows) => Math.min(Math.ceil(rows / PAGE_SIZE), entryPages ?? MAX_PAGES_CAP);
      const descPages = pagesFor(Math.min(total, ORACLE_WINDOW));
      let ok = await walk(facets, SORT_DESC, 1, descPages, out, true);
      let reach = descPages * PAGE_SIZE;
      if (ok && total > reach && reach >= ORACLE_WINDOW) {
        // The rest is the oldest postings: read a full window from the other
        // end (see ORACLE_WINDOW), then keep one copy of each posting.
        const ascPages = pagesFor(ORACLE_WINDOW);
        ok = await walk(facets, SORT_ASC, 0, ascPages, out, true);
        reach += ascPages * PAGE_SIZE;
        const byUrl = new Map(out.map((j) => [j.url, j]));
        out.length = 0;
        out.push(...byUrl.values());
      }
      // Postings come and go while we page, so 98% of the total counts as whole.
      return report(out, { total, truncated: !ok || reach < total || out.length < total * 0.98 });
    };

    return sliceCrawl({
      name: `oraclecloud: ${entry.name}`,
      cap: ORACLE_WINDOW,
      // A top-10 facet that misses postings is worse than the two-ended read.
      partial: SLICING.partial ?? true,
      order: SLICING.order,
      key: (j) => j.url,
      probe,
      fetchAll,
    });
  },
};
