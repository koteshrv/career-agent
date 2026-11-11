// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Workday provider — hits the public CXS jobs endpoint (POST, paginated).
// Auto-detects from careers_url pattern
// `https://<tenant>.<instance>.myworkdayjobs.com[/<locale>]/<site>`,
// e.g. https://23andme.wd5.myworkdayjobs.com/23 →
//      POST https://23andme.wd5.myworkdayjobs.com/wday/cxs/23andme/23/jobs
//
// Workday only exposes a relative "postedOn" label ("Posted Today",
// "Posted 5 Days Ago", "Posted 30+ Days Ago"); postedAt is derived from it
// and omitted for the unbounded "30+ Days Ago" form.
//
// Optional `workday: { appliedFacets: { <facetParameter>: [<id>, ...] } }` on
// the entry scopes the pull server-side. Needed for a tenant whose global board
// is larger than Workday's 2000-result cap (Walmart: India is only reachable
// through its locationCountry facet).

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from './_http.mjs';
import { report, sliceCrawl, slicingConfig } from './_slicing.mjs';

const PAGE_SIZE = 20;

// One CXS search returns at most 2,000 postings: `total` itself saturates at
// 2000 (Genpact, live 2026-10: total 2000, its timeType facet counts 2,194) and
// offsets past it repeat page 0. A board reporting this many is sliced by its
// own facets (see _slicing.mjs) until every slice is under it.
const SLICING = slicingConfig('workday');
export const WORKDAY_CAP = SLICING.cap;

// Safety cap on pagination — applied regardless of what the upstream reports
// as `total` (or, when `total` is absent, regardless of how many full pages
// keep coming back), so a misbehaving/compromised API can't drive this into
// fetching an unbounded number of pages. Override with `max_pages` on the
// portal entry for a tenant that genuinely exceeds it.
const DEFAULT_MAX_PAGES = 100;
// Hard ceiling even for an explicit override. 1500 pages (30,000 postings)
// covers known large tenants (dollartree: 23,609; oreillyauto: 17,061;
// cvshealth: ~16,800) with headroom — not a completeness guarantee, since a
// company directory this size has no fixed upper bound.
const MAX_PAGES_CAP = 1500;

// Retry policy for transient page failures (429 rate-limit, 5xx, timeouts/aborts),
// via providers/_http.mjs's shared fetchJsonWithRetry. Workday's CXS API is
// fronted by a WAF that rate-limits in bursts; without retry, a single 429
// silently truncates an entire tenant (e.g. a 3,383-posting tenant reduced to
// 20 jobs on page 2). Non-transient errors (4xx other than 429) are not
// retried — retrying a malformed request just wastes the budget.
const RETRY_POLICY = { retries: 3 };

// Delay between successive pages *within one tenant's own pagination loop*
// (not between tenants — that's scan-ats-full.mjs's concurrency, a separate
// knob). A burst of same-host requests with zero delay risks Workday's
// WAF-level rate limiting on any tenant that paginates several pages deep
// (large boards like rollsroyce, sec, roche). Only tenants that loop past
// page 1 pay this; no-date-skip and early-stopped tenants never do.
const INTER_PAGE_DELAY_MS = 150;

// Workday returns postings newest-first, so pagination can stop once a
// page's oldest *dated* posting is well past --since — no point paying for
// (and rate-limit-risking) pages that are entirely stale. Only unambiguous
// numeric ages ("Posted N Days Ago", N < 30) count for this; the unbounded
// "30+ Days Ago" bucket never triggers it, so a wide --since (>=30 days)
// simply never early-stops rather than risk a false stop.
//
// The sort isn't perfectly monotonic day-to-day — some tenants (e.g. Adobe)
// return day-labels slightly out of order across consecutive postings ("27
// Days Ago | 26 Days Ago | 27 Days Ago"), roughly 1 day of jitter. The
// margin only needs to clear that; 2 is double it as a plain safety factor,
// not a second measurement.
const EARLY_STOP_MARGIN_MS = 2 * 86_400_000;

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function sleep(ms, ctx) {
  if (typeof ctx?.sleep === 'function') return ctx.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * True once a page's oldest unambiguously-dated posting is past the --since window.
 *
 * Undated postings are invisible here. A page of nothing but undated postings
 * never stops pagination (the `dated.length === 0` guard), but a page that
 * mixes stale dated postings with undated ones does — and the undated ones on
 * later pages are then never fetched, even though scan.mjs's date filters
 * would have accepted them. Exported for test-all.mjs, which pins that
 * behaviour so it can't drift without the docs drifting too.
 */
export function pageIsPastWindow(pageJobs, sinceMs) {
  if (typeof sinceMs !== 'number') return false;
  const dated = pageJobs.map((j) => j.postedAt).filter((v) => typeof v === 'number');
  if (dated.length === 0) return false;
  return Math.min(...dated) < sinceMs - EARLY_STOP_MARGIN_MS;
}

function resolveEndpoint(entry) {
  // Try api: first, then careers_url (mirrors greenhouse/ashby), returning the
  // first that matches the Workday tenant pattern. This lets a branded page
  // (e.g. https://www.ptc.com/en/careers) stay as careers_url while the Workday
  // tenant URL is pinned via api: — and, because we fall through on a non-match,
  // a non-Workday api: value doesn't shadow a valid careers_url.
  for (const url of [entry.api, entry.careers_url]) {
    if (typeof url !== 'string' || !url) continue;
    const m = url.match(/^https:\/\/([\w-]+)\.(?:(wd[\w-]*)\.)?myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)/);
    if (!m) continue;
    const [, tenant, instance, site] = m;
    const origin = `https://${tenant}.${instance ? `${instance}.` : ''}myworkdayjobs.com`; // instance is absent on migrated tenants (nxp.myworkdayjobs.com)
    return {
      api: `${origin}/wday/cxs/${tenant}/${site}/jobs`,
      // externalPath is relative to the site, not the host root — without the
      // site segment the URL 404s.
      jobBase: `${origin}/${site}`,
      origin,
    };
  }
  return null;
}

function parsePostedOn(label) {
  if (!label) return undefined;
  if (/posted\s+today/i.test(label)) return Date.now();
  if (/posted\s+yesterday/i.test(label)) return Date.now() - 86_400_000;
  const m = label.match(/posted\s+(\d+)(\+?)\s*day/i);
  if (!m || m[2] === '+') return undefined; // "30+ Days Ago" — unbounded, no usable date
  return Date.now() - Number(m[1]) * 86_400_000;
}

// Workday URL path encodes location as /job/{Location-Slug}/{title-slug}.
// Use it as fallback when locationsText is absent (common on some tenants).
function locationFromPath(externalPath) {
  const m = String(externalPath || '').match(/\/job\/([^/]+)\//);
  if (!m) return '';
  let segment;
  try { segment = decodeURIComponent(m[1]); } catch { segment = m[1]; }
  return segment.replace(/-/g, ' ');
}

export function parseWorkdayResponse(json, entry) {
  const ep = resolveEndpoint(entry);
  const jobBase = ep?.jobBase || '';
  const postings = Array.isArray(json?.jobPostings) ? json.jobPostings : [];
  const jobs = [];
  for (const j of postings) {
    if (j == null) continue;
    if (!j.externalPath || !String(j.title || '').trim()) continue;
    jobs.push({
      title: j.title || '',
      url: jobBase + j.externalPath,
      company: entry.name,
      location: j.locationsText || locationFromPath(j.externalPath),
      postedAt: parsePostedOn(j.postedOn),
    });
  }
  return jobs;
}

/**
 * The facets one CXS response offers, flattened: location facets arrive nested
 * under `locationMainGroup` (Region / Country / Locations sub-facets). Location
 * facets are marked non-exclusive (a posting can list several locations).
 * @returns {import('./_slicing.mjs').Facet[]}
 */
export function workdayFacets(json) {
  const out = [];
  const walk = (list) => {
    for (const f of Array.isArray(list) ? list : []) {
      if (!f?.facetParameter || !Array.isArray(f.values)) continue;
      if (f.values.some((v) => v?.facetParameter)) { walk(f.values); continue; }
      out.push({
        dim: f.facetParameter,
        exclusive: !/location|country|region/i.test(f.facetParameter),
        values: f.values.filter((v) => v?.id).map((v) => ({ id: String(v.id), count: typeof v.count === 'number' ? v.count : undefined })),
      });
    }
  };
  walk(json?.facets);
  return out;
}

const GROUP_SEP = '|';
// Workday answers 400/500 once a facet lists a few hundred ids (200 ok, 300 not, on TJX).
const GROUP_MAX_IDS = 100;

/**
 * Pack the values of a many-valued, non-exclusive facet (a tenant's flat
 * `locations`, thousands of one-store values) into groups whose counts sum
 * below `cap` (and at most GROUP_MAX_IDS ids); Workday ORs several ids of one facet, so a group is one query.
 * A group's id joins its members' ids with '|' (withFilters splits it back).
 * Counts over-state a group (multi-location postings), never under-state it,
 * so a group under the cap is a leaf. Facets with unknown counts, few values
 * or exclusive splits are left alone.
 */
export function packFacets(facets, cap) {
  return facets.map((f) => {
    if (f.exclusive || f.values.length <= 20 || !f.values.every((v) => typeof v.count === 'number' && !v.id.includes(GROUP_SEP))) return f;
    const bins = [];
    for (const v of [...f.values].sort((a, b) => b.count - a.count)) {
      const bin = v.count < cap ? bins.find((b) => b.count + v.count < cap && b.ids.length < GROUP_MAX_IDS) : null;
      if (bin) { bin.ids.push(v.id); bin.count += v.count; } else bins.push({ ids: [v.id], count: v.count });
    }
    return { ...f, values: bins.map((b) => ({ id: b.ids.join(GROUP_SEP), count: b.count })) };
  });
}

/**
 * The country facet values whose descriptor matches one of `wanted` (case-insensitive),
 * searched through nested location groups. Returns { param, ids } for the first
 * country facet that matches, { param, ids: [] } when a country facet exists but
 * holds none of them, or null when the board has no country facet at all.
 */
export function findCountryFacet(json, wanted) {
  const want = wanted.map((w) => w.trim().toLowerCase()).filter(Boolean);
  let empty = null;
  const walk = (list) => {
    for (const f of Array.isArray(list) ? list : []) {
      if (!f?.facetParameter || !Array.isArray(f.values)) continue;
      if (f.values.some((v) => v?.facetParameter)) { const r = walk(f.values); if (r) return r; continue; }
      if (!/country/i.test(f.facetParameter)) continue;
      const ids = f.values.filter((v) => v?.id && want.includes(String(v.descriptor || '').trim().toLowerCase())).map((v) => String(v.id));
      if (ids.length) return { param: f.facetParameter, ids };
      empty ||= { param: f.facetParameter, ids: [] };
    }
    return null;
  };
  const hit = walk(json?.facets);
  if (hit) return hit;
  if (empty) return empty;
  // No country facet: use location values whose descriptor names the country
  // ("Bengaluru, India"). Zero matches proves nothing here, so it stays null.
  const loc = workdayFacets(json).find((f) => f.dim === 'locations');
  const named = [];
  // Descriptors like "1401-GIPL: Kharadi Park, Pune" never say "India" (Genpact: ~20% of its
  // Indian jobs), so India also matches its major cities.
  const cities = want.includes('india') ? '|bengaluru|bangalore|hyderabad|pune|chennai|mumbai|gurgaon|gurugram|noida|kolkata|delhi|ahmedabad|kochi|coimbatore|jaipur|chandigarh|indore|vadodara|thiruvananthapuram|mysuru|nagpur|bhubaneswar|lucknow' : '';
  const re = new RegExp(`\\b(${want.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}${cities})\\b`, 'i');
  // "CA-Delhi", "Store 02274 Delhi Township OH", "Indianapolis, IN 46204": a US state code makes an Indian city
  // name a false hit (Dollar Tree, O'Reilly). IN is left out: it is Indiana and India's own code.
  const st = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TX|UT|VT|VA|WA|WV|WI|WY|DC';
  const usState = new RegExp(`^(${st})[-:\\s]|[,\\s](${st})(\\s+\\d{4,5})?\\s*$`);
  const named_ok = (d) => !usState.test(d) && re.test(d);
  const scan = (list) => { for (const f of Array.isArray(list) ? list : []) {
    if (f?.facetParameter === 'locations') for (const v of f.values || []) { if (v?.id && named_ok(String(v.descriptor || ''))) named.push(String(v.id)); }
    else if (Array.isArray(f?.values)) scan(f.values);
  } };
  if (loc) scan(json.facets);
  return named.length ? { param: 'locations', ids: named, viaLocations: true } : null;
}

/** @type {Provider} */
export default {
  id: 'workday',

  detect(entry) {
    const ep = resolveEndpoint(entry);
    return ep ? { url: ep.api } : null;
  },

  /**
   * Fetch all job postings for a Workday-backed entry, paginating through
   * the tenant's CXS API.
   *
   * Some tenants front their CXS API with Cloudflare bot management (seen
   * live: geico) that 500s requests missing ordinary browser headers — the
   * default UA/accept-language-less request trips it even over plain HTTPS
   * with no other red flags. A real Chrome UA + accept-language + matching
   * origin/referer clears it without needing per-tenant config (same fix
   * as providers/glints.mjs's firewall).
   *
   * @param {{ name?: string, api?: string, careers_url?: string, max_pages?: number }} entry
   * @param {{ fetchJson: (url: string, opts?: object) => Promise<any>, sinceMs?: number, maxPages?: number, syntheticEntries?: boolean }} ctx
   * @returns {Promise<Array<{title: string, url: string, company: string, location: string, postedAt?: number}>>}
   */
  async fetch(entry, ctx) {
    const ep = resolveEndpoint(entry);
    if (!ep) throw new Error(`workday: cannot derive CXS endpoint for ${entry.name}`);

    const postOpts = {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': BROWSER_LIKE_USER_AGENT,
        'accept-language': 'en-US,en;q=0.9',
        origin: ep.origin,
        referer: `${ep.jobBase}/`,
      },
    };
    // limit is a string on purpose: the WAF on newer Workday hosts (wd102/wd107: Vena Energy, Vialto) 403s any body with a numeric "limit"; Workday accepts "20" everywhere.
    const makeBody = (offset, appliedFacets = {}, text) => JSON.stringify({ limit: String(PAGE_SIZE), offset, searchText: text ?? (ctx?.keyword || ''), appliedFacets });
    const sinceMs = typeof ctx?.sinceMs === 'number' ? ctx.sinceMs : null;

    // 1. Initial Pre-Flight Request to grab Facets & First Page
    const entryFacets = entry.workday?.appliedFacets;
    let activeFacets = entryFacets && typeof entryFacets === 'object' && !Array.isArray(entryFacets) ? { ...entryFacets } : {};
    const request = (offset, facets, text) => fetchJsonWithRetry(ctx, ep.api, { ...postOpts, body: makeBody(offset, facets, text) }, RETRY_POLICY);
    let first = await request(0, activeFacets);
    
    // 2. Dynamic Auto-Facet Mapping
    if (ctx?.location && Array.isArray(first?.facets)) {
        const targetLoc = ctx.location.toLowerCase();
        let foundFacetId = null;
        let foundFacetParam = null;
        
        for (const facet of first.facets) {
            if (facet.facetParameter && facet.facetParameter.toLowerCase().includes("location")) {
                if (Array.isArray(facet.values)) {
                    for (const val of facet.values) {
                        if (val.descriptor && val.descriptor.toLowerCase().includes(targetLoc)) {
                            foundFacetId = val.id;
                            foundFacetParam = facet.facetParameter;
                            break;
                        }
                    }
                }
            }
            if (foundFacetId) break;
        }
        
        if (foundFacetId) {
            console.log(`\n🔥 WORKDAY AUTO-FACET: Mapped location '${ctx.location}' to facet ID '${foundFacetId}' on ${foundFacetParam}! 🔥\n`);
            activeFacets[foundFacetParam] = [foundFacetId];
            
            // Re-fetch the first page using the newly discovered Facet ID
            first = await request(0, activeFacets);
        } else {
            console.warn(`⚠️ WORKDAY AUTO-FACET: Could not find a facet matching '${ctx.location}'. Falling back to global search.`);
        }
    }

    // 3. Country mode (entry.countries or SEEDER_WORKDAY_COUNTRIES): list only the
    // matching country facet values. No country facet -> full listing, tagged.
    const wanted = Array.isArray(entry.countries) && entry.countries.length ? entry.countries.map(String)
      : (process.env.SEEDER_WORKDAY_COUNTRIES || '').split(',').filter((c) => c.trim());
    let countryFilter = null;
    if (wanted.length) {
      const hit = findCountryFacet(first, wanted);
      if (!hit && typeof first?.total === 'number' && first.total >= WORKDAY_CAP) {
        // A huge board with no country handle: Workday's keyword search narrows it
        // to postings mentioning the country, kept only where the location names it.
        // Multi-location postings ("30 Locations") can't be told apart and are missed.
        const re = new RegExp(`\\b(${wanted.map((w) => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
        const kw = { ...ctx, keyword: wanted[0] };
        const raw = await fetchAllKeyword(kw);
        const kept = raw.filter((j) => re.test(j.location));
        return Object.defineProperty(report(kept, { total: kept.length, truncated: raw.truncated }), 'country_filter', { value: 'keyword', configurable: true, writable: true, enumerable: false });
      }
      if (!hit) countryFilter = 'unavailable';
      else if (!hit.ids.length) {
        // The board has a country facet but no posting in these countries.
        return Object.defineProperty(report([], { total: 0 }), 'country_filter', { value: 'empty', configurable: true, writable: true, enumerable: false });
      } else {
        countryFilter = hit.viaLocations ? 'applied-via-locations' : 'applied';
        activeFacets[hit.param] = hit.ids;
        await sleep(INTER_PAGE_DELAY_MS, ctx);
        first = await request(0, activeFacets);
      }
    }
    async function fetchAllKeyword(kctx) {
      const f = await request(0, activeFacets, kctx.keyword);
      return pullQuery(activeFacets, f, kctx.keyword);
    }
    const tag = (jobs) => (countryFilter ? Object.defineProperty(jobs, 'country_filter', { value: countryFilter, configurable: true, writable: true, enumerable: false }) : jobs);

    // A full pull (not a liveness probe, not a --since window) of a board at
    // the cap is sliced by facet; anything else is one paginated query.
    const firstTotal = typeof first?.total === 'number' ? first.total : null;
    if (!ctx?.maxPages && sinceMs === null && entry.workday?.slice !== false
      && firstTotal !== null && firstTotal >= WORKDAY_CAP) {
      const withFilters = (filters) => ({
        ...activeFacets,
        ...Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, v.split(GROUP_SEP)])),
      });
      return tag(await sliceCrawl({
        name: `workday: ${entry.name}`,
        cap: WORKDAY_CAP,
        order: SLICING.order,
        probe: async (filters) => {
          let json = first;
          if (Object.keys(filters).length) {
            await sleep(INTER_PAGE_DELAY_MS, ctx);
            json = await request(0, withFilters(filters));
          }
          return { total: typeof json?.total === 'number' ? json.total : null, facets: packFacets(workdayFacets(json), WORKDAY_CAP), json };
        },
        fetchAll: (filters, probed) => pullQuery(withFilters(filters), probed.json),
      }));
    }
    return tag(await pullQuery(activeFacets, first));

    /** Page one query (appliedFacets) to its end, starting from its fetched first page. */
    async function pullQuery(activeFacets, first, text) {
      const jobs = parseWorkdayResponse(first, entry);

      const total = typeof first?.total === 'number' ? first.total : null;
      const firstPostings = Array.isArray(first?.jobPostings) ? first.jobPostings : [];
      const maxPages = resolveMaxPages(entry);

      // How many pages to fetch in total (including the first, already-fetched
      // one): bounded by `total` when the server reports it, always capped at
      // maxPages. When `total` is absent, only probe further pages if the first
      // one was full — a short first page already means there's nothing more.
      let pagesToFetch = total !== null
        ? Math.min(Math.ceil(total / PAGE_SIZE), maxPages)
        : (firstPostings.length >= PAGE_SIZE ? maxPages : 1);

      // Honor a context page cap — verify-portals' liveness probe sets
      // `ctx.maxPages: 1` so it only needs to know a board is live, not its full
      // count. Without this we'd fetch page 0, then request page 1 and trip the
      // probe's second-request sentinel; fetchJsonWithRetry treats that abort as
      // transient and retries it RETRY_POLICY.retries times (with backoff) before giving up
      // — noisy in the logs and rude to the tenant. Capping here makes workday a
      // "cooperating provider" that stops after one page and reports an exact
      // first-page count. Kept separate from `maxPages` so the entry-cap warning
      // below (pagesToFetch === maxPages) stays quiet. No effect on real scans,
      // which don't set ctx.maxPages.
      const ctxCap = Number.isInteger(ctx?.maxPages) && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
      pagesToFetch = Math.min(pagesToFetch, ctxCap);

      // Why pagination stopped — drives which warning (if any) fires below.
      // 'fetch-error' must NOT produce the "raise max_pages" advice: that knob
      // does nothing for a tenant that died on a rate limit rather than hit the cap.
      let stopReason = 'complete';
      if (pageIsPastWindow(jobs, sinceMs)) stopReason = 'early-stop';
      // Some tenants' CXS responses never include postedOn at all (e.g.
      // adventhealth, on every page). Early-stop can't apply then — there's
      // no dated posting to recognize as "past the window".
      const sawAnyDatedPosting = jobs.some((j) => typeof j.postedAt === 'number');

      // Zero dated postings on page 0, --include-undated off, --since-bounded
      // scan: further pagination is pure waste — every posting from this
      // tenant will be dropped downstream as undated regardless of page count
      // (newest-first sort means if the *freshest* postings lack a date, older
      // ones will too). Return page 0's results instead of grinding to maxPages.
      if (stopReason === 'complete' && sinceMs !== null && ctx?.includeUndated !== true
        && !sawAnyDatedPosting && jobs.length > 0) {
        stopReason = 'no-date-skip';
      }

      // Sequential, not concurrent (mirrors providers/4dayweek.mjs, thehub.mjs,
      // arbeitnow.mjs, jibeapply.mjs) — a single tenant's API has no reason to
      // receive a burst of parallel requests, and a mid-run failure stops
      // cleanly with whatever pages were already gathered instead of
      // discarding them (Promise.all would fail the whole batch on one error).
      let page = 1;
      if (stopReason === 'complete') {
        for (; page < pagesToFetch; page++) {
          await sleep(INTER_PAGE_DELAY_MS, ctx);
          let json;
          try {
            json = await request(page * PAGE_SIZE, activeFacets, text);
          } catch (err) {
            const jobsSummary = `${jobs.length}${total !== null ? ` of ${total}` : ''} jobs`;
            // err.attempts (set by fetchJsonWithRetry) is the actual request count —
            // a non-retryable error can end the loop after just one attempt, well
            // short of RETRY_POLICY.retries + 1.
            const attempts = err.attempts ?? RETRY_POLICY.retries + 1;
            console.error(`⚠️  workday: ${entry.name} truncated at ${page + 1} of ${pagesToFetch} pages after ${attempts} attempts (${jobsSummary}): ${err.message}`);
            stopReason = 'fetch-error';
            break;
          }
          const pageJobs = parseWorkdayResponse(json, entry);
          jobs.push(...pageJobs);
          if (total === null) {
            const postings = Array.isArray(json?.jobPostings) ? json.jobPostings : [];
            if (postings.length < PAGE_SIZE) break; // short page → last page reached
          }
          if (pageIsPastWindow(pageJobs, sinceMs)) { stopReason = 'early-stop'; break; }
        }
        if (stopReason === 'complete' && page === pagesToFetch && pagesToFetch === maxPages
        && (total === null || total >= maxPages * PAGE_SIZE)) {
          stopReason = 'cap';
        }
      }

      // The cap is a safety net, not a working limit — silent by design, but a
      // tenant that actually hits it needs to be surfaced, in one short line
      // (a full-directory scan can hit this on dozens of tenants).
      //
      // "raise max_pages" only applies when `entry` is a real portals.yml
      // tracked_companies entry — there is something to edit. scan-ats-full.mjs's
      // reverse scan synthesizes entries from the external dataset, so there's no
      // portal entry to point at, and no fixed cap can guarantee full coverage of
      // an unbounded company directory anyway; nothing else to suggest there.
      //
      // The branch below used to key on `sinceMs === null` as a proxy for that
      // distinction, which held only because scan-ats-full.mjs was the sole
      // caller setting it. #2418 broke the proxy — `scan.mjs --since` sets
      // ctx.sinceMs too, so a tracked entry lost the actionable half of the
      // message on every --since run (#2495). Provenance is now stated by the
      // caller instead of inferred from an unrelated flag, so a future caller
      // that starts setting sinceMs cannot re-couple the two concerns.
      //
      // Absence means "tracked": scan-ats-full.mjs is the only caller that
      // synthesizes entries AND can reach the cap (discover-ats.mjs and
      // verify-portals.mjs both probe with ctx.maxPages: 1, which never sets
      // stopReason to 'cap'), so it is the one place that opts out.
      const syntheticEntries = ctx?.syntheticEntries === true;
      if (stopReason === 'cap') {
        const jobsSummary = `${jobs.length}${total !== null ? ` of ${total}` : ''} jobs`;
        if (!syntheticEntries) {
          console.error(`⚠️  workday: ${entry.name} truncated at max_pages=${maxPages} (${jobsSummary}) — raise max_pages on this entry for more`);
        } else {
          // Workday's CXS backend can report `total` as exactly
          // maxPages*PAGE_SIZE when the real count is far higher (e.g.
          // dickssportinggoods: total=2000, public site lists 7,120; requests
          // at offset 2000/4000 return the same first posting as offset 0).
          // Flag it, don't explain it here.
          const suspectTag = total !== null && total === maxPages * PAGE_SIZE ? ' (total may be Workday-capped, not real)' : '';
          console.error(`⚠️  workday: ${entry.name} truncated at ${maxPages} pages (${jobsSummary})${suspectTag}`);
        }
      }
      // 'no-date-skip' hits many tenants in a full-directory scan (a company
      // with several Workday sites, like a1group or ashealthnet, triggers it
      // once per site) — a console.error per hit would repeat thousands of
      // times, so tag the array instead; scan-ats-full.mjs aggregates it into
      // one summary line.
      if (stopReason === 'no-date-skip') jobs.workdayNoDateSkip = true;
      // 'fetch-error' means retries were exhausted mid-pagination while 19
      // other tenants were hammering the same uplink. scan-ats-full.mjs
      // collects tagged tenants and retries them sequentially after the
      // parallel sweep, when the line is quiet — same array-tag pattern as
      // workdayNoDateSkip (no extra per-tenant logging here).
      if (stopReason === 'fetch-error') jobs.workdayTruncated = true;

      return report(jobs, { total, truncated: stopReason === 'fetch-error' || stopReason === 'cap' });
    }
  },
};
