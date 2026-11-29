// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Eightfold AI provider — hits the public per-tenant Talent Acquisition JSON
// API (zero-auth GET, no token or cookie). Eightfold hosts branded career
// sites for large enterprises (Bayer, Vodafone, PepsiCo, Autodesk, Micron, …).
//
// Host pattern (per-tenant):
//   <tenant>.eightfold.ai        e.g. bayer.eightfold.ai
//
// Career page URL:
//   https://<tenant>.eightfold.ai/careers[?domain=<domain>]
// Many tenants also front the same board on a branded CNAME
// (careers.<company>.com). That host is deliberately NOT accepted: the API is
// host-pinned to *.eightfold.ai, so an entry must point at the canonical
// tenant host. Set `careers_url` (or `api`) to the eightfold.ai form.
//
// JSON API (GET, zero-auth):
//   https://<tenant>.eightfold.ai/api/apply/v2/jobs
//   ?domain=<domain>&start=<n>&num=<n>
//   `domain` is OPTIONAL — the server infers it from the tenant host and
//   echoes it back as `domain` in the response, so omitting it still returns
//   that tenant's board. It is still sent when the entry supplies one,
//   because multi-brand tenants scope their board by it.
//   Response: { positions: [...], count: <total>, domain: "<domain>" }.
//   Per position: id, name, posting_name, location, locations[], department,
//   business_unit, t_create/t_update (epoch SECONDS), canonicalPositionUrl,
//   display_job_id.
//
// PAGE SIZE IS SERVER-CAPPED AT 10. Requesting num=25/50/100/200 all return
// exactly 10 rows (measured against a 616-posting tenant). So a large board
// costs count/10 requests; the page cap below is what keeps that bounded, and
// `max_pages` on the entry raises it for a genuinely huge tenant.
//
// PCSX TENANTS (Microsoft, Qualcomm, …). Eightfold's newer "PCSX" front end
// answers the classic API above with 403 {"message":"Not authorized for PCSX"}.
// When page 0 gets exactly that, fetch() falls back to
//   https://<tenant>.eightfold.ai/api/pcsx/search
//   ?domain=<domain>&query=&location=<filter>&start=<n>&sort_by=timestamp
//   Response: { data: { positions: [...], count: <total> } }.
//   Per position: id, name, locations[], postedTs/creationTs (epoch SECONDS),
//   positionUrl ("/careers/job/<id>").
// Classic tenants never see that 403, so their behaviour is unchanged.
// Entry keys for a PCSX tenant:
//   careers_url / api   as above; `domain` is REQUIRED by the PCSX API. With
//                       `api` on the eightfold.ai host, a branded https
//                       `careers_url` becomes the base of the job links.
//   eightfold.location  optional free-text server-side location filter
//                       (e.g. { "location": "India" }).
// PCSX is also 10 rows per page (page_size>10 → 400 "Too many rows
// requested"; num/limit ignored), so a 2,400-posting board is ~240 requests.
// It fits the caller's 300 s timeout only because the visitor cookie from
// page 0 is replayed (see PCSX_PAGE_DELAY_MS) and two pages run at a time;
// the loop still stops at PCSX_BUDGET_MS with a warning rather than be killed.
//
// Known limitation: several tenants front the API with a WAF that 403s
// datacenter/cloud egress IPs. That is an environment/IP issue, not a provider
// bug — the same request succeeds from a residential IP. A browser-like
// User-Agent is sent to reduce (not eliminate) the friction.

import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, fetchResponseWithRetry } from './_http.mjs';
import { report, sliceCrawl, slicingConfig } from './_slicing.mjs';

const EIGHTFOLD_HOST_RE = /^[a-z0-9-]+\.eightfold\.ai$/i;

// The API refuses to return more than 10 rows per request regardless of `num`.
const PAGE_SIZE = 10;
// Page cap when the API reports no `count`. With a count, the page count
// comes from it (up to MAX_PAGES_CAP), so a large board is no longer cut at
// 2,000; `max_pages` on the entry still bounds it explicitly.
const DEFAULT_MAX_PAGES = 200;
// Hard ceiling even for an explicit override (10,000 postings).
const MAX_PAGES_CAP = 1000;
const SLICING = slicingConfig('eightfold');
// Same-host pacing between pages inside one tenant's own pagination loop.
// Eightfold's edge rate-limits bursts, and a 616-job board is 62 requests.
const INTER_PAGE_DELAY_MS = 150;

const RETRY_POLICY = { retries: 3, baseDelayMs: 500, maxDelayMs: 8_000 };

// PCSX pacing. The search response sets visitor cookies (_vs, _vscid); sent
// back like a browser does, 60 consecutive pages at 250 ms drew no 429.
// WITHOUT them every request looks like a new visitor and is throttled hard
// (~36% 429s at 1 s spacing, still ~25% at 2 s on one tenant), so a transport
// that hides Set-Cookie drops to one slow worker.
const PCSX_PAGE_DELAY_MS = 250;
const PCSX_CONCURRENCY = 2;
const PCSX_NO_COOKIE_DELAY_MS = 2_000;
// A 429 carries no Retry-After and clears within ~3–10 s, hence the longer backoff.
const PCSX_RETRY_POLICY = { retries: 4, baseDelayMs: 2_000, maxDelayMs: 10_000 };
// Wall-clock budget for one PCSX pull: the Python caller kills the bridge at
// 300 s and would lose everything, so stop early and return what we have.
const PCSX_BUDGET_MS = 240_000;
// PCSX page cap when the entry sets no max_pages. A query whose count reaches
// it (10,000 postings) is sliced by the location facet the search returns
// (filterDef.facets.locations, top values only) via _slicing.mjs.
const PCSX_DEFAULT_MAX_PAGES = 1000;

/**
 * SSRF guard — every request URL passes through here before it is fetched.
 *
 * @param {string} url
 * @returns {string} the same URL, when it is a trusted Eightfold endpoint.
 */
function assertEightfoldUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`eightfold: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') throw new Error(`eightfold: URL must use HTTPS: ${url}`);
  if (!EIGHTFOLD_HOST_RE.test(parsed.hostname)) {
    throw new Error(`eightfold: untrusted hostname "${parsed.hostname}" — must match *.eightfold.ai`);
  }
  return url;
}

/** @param {number} ms @param {any} ctx */
function sleep(ms, ctx) {
  if (typeof ctx?.sleep === 'function') return ctx.sleep(ms);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Eightfold reports timestamps as epoch SECONDS (`t_create`, `t_update`), not
 * the ISO strings every other provider gets. Converted here; anything
 * non-finite or non-positive is dropped rather than guessed at.
 *
 * @param {unknown} value
 * @returns {number|undefined} epoch ms, or undefined.
 */
function epochSecondsToMs(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n * 1000);
}

/**
 * Resolve the tenant host from a portal entry. `entry.api` takes precedence
 * over `entry.careers_url` (mirrors greenhouse/ashby/oraclecloud) so a branded
 * careers page can stay as careers_url while the tenant host is pinned via
 * api:. An explicit `entry.eightfold.domain` (or a dotted `entry.domain`)
 * overrides any `?domain=` in the URL.
 *
 * @param {import('./_types.js').PortalEntry & {domain?: string}} entry
 * @returns {{host: string, domain: (string|null)}|null}
 */
export function resolveTenant(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw) continue;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    if (!EIGHTFOLD_HOST_RE.test(parsed.hostname)) continue;

    // In providers.json `domain` is the company CATEGORY ("big-tech"), which
    // the bridge passes through — so it only counts as an Eightfold domain
    // when it looks like one (has a dot). `eightfold.domain` is unambiguous.
    const override = [/** @type {any} */ (entry).eightfold?.domain, entry.domain]
      .map((d) => (typeof d === 'string' ? d.trim() : ''))
      .find((d) => d.includes('.')) || null;
    const fromUrl = parsed.searchParams.get('domain');
    const domain = override || (fromUrl && fromUrl.trim() ? fromUrl.trim() : null);

    return { host: parsed.hostname.toLowerCase(), domain };
  }
  return null;
}

/**
 * Build the jobs API URL for one page.
 *
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {number} [start] - Row offset (0-based).
 * @param {number} [num]   - Requested page size; the server caps it at 10.
 * @returns {string}
 */
export function buildApiUrl(tenant, start = 0, num = PAGE_SIZE) {
  const params = new URLSearchParams();
  if (tenant.domain) params.set('domain', tenant.domain);
  params.set('start', String(start));
  params.set('num', String(num));
  return `https://${tenant.host}/api/apply/v2/jobs?${params.toString()}`;
}

/**
 * Fallback posting URL for a position with no `canonicalPositionUrl`.
 *
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {string} pid
 * @returns {string}
 */
export function buildJobUrl(tenant, pid) {
  const params = new URLSearchParams();
  params.set('pid', pid);
  if (tenant.domain) params.set('domain', tenant.domain);
  return `https://${tenant.host}/careers?${params.toString()}`;
}

/**
 * Assemble a location string. Prefers the flat `location` field, else joins
 * the `locations[]` array. Deduped, joined with " · " like ashby's
 * secondaryLocations handling so scan.mjs's location_filter sees every city
 * a multi-site role is open to.
 *
 * @param {any} p
 * @returns {string}
 */
function assembleLocation(p) {
  const parts = [];
  if (typeof p.location === 'string' && p.location.trim()) parts.push(p.location.trim());
  if (Array.isArray(p.locations)) {
    for (const loc of p.locations) {
      if (typeof loc === 'string' && loc.trim()) parts.push(loc.trim());
    }
  }
  return [...new Set(parts)].join(' · ');
}

/**
 * Pure normalizer for one `/api/apply/v2/jobs` response. Exported for unit
 * tests. Returns [] for null / {} / non-array / {positions: null}.
 *
 * Drop rules (a dropped row is silently omitted, never emitted half-formed):
 *   - no title (`name`, falling back to `posting_name`)
 *   - no usable https URL — `canonicalPositionUrl` must parse as https:, and
 *     when it is absent/unusable there must be an `id` to build the tenant
 *     fallback URL from. The URL is the dedup key downstream.
 *
 * `canonicalPositionUrl` frequently points at a branded host
 * (talent.bayer.com), not eightfold.ai. That is accepted: these URLs are
 * display-only — written to pipeline/history, never fetched by the scanner —
 * exactly as jobvite.mjs treats its applyURLs. Host-pinning applies to
 * endpoints WE request, not to links we merely record.
 *
 * @param {unknown} json
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {string} companyName
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number}>}
 */
export function parseEightfoldResponse(json, tenant, companyName) {
  if (!json || typeof json !== 'object') return [];
  const positions = /** @type {any} */ (json).positions;
  if (!Array.isArray(positions)) return [];

  const out = [];
  for (const p of positions) {
    if (!p || typeof p !== 'object') continue;

    const title = (typeof p.name === 'string' && p.name.trim())
      ? p.name.trim()
      : (typeof p.posting_name === 'string' ? p.posting_name.trim() : '');
    if (!title) continue;

    let url = '';
    const canonical = typeof p.canonicalPositionUrl === 'string' ? p.canonicalPositionUrl.trim() : '';
    if (canonical) {
      try {
        const parsed = new URL(canonical);
        if (parsed.protocol === 'https:') url = parsed.href;
      } catch {
        // malformed — fall through to the tenant fallback
      }
    }
    if (!url) {
      const pid = p.id != null && `${p.id}`.trim() ? `${p.id}`.trim() : '';
      if (pid) url = buildJobUrl(tenant, pid);
    }
    if (!url) continue;

    /** @type {{title: string, url: string, company: string, location: string, postedAt?: number}} */
    const job = {
      title,
      url,
      company: companyName,
      location: assembleLocation(p),
    };
    const postedAt = epochSecondsToMs(p.t_create) ?? epochSecondsToMs(p.t_update);
    if (postedAt !== undefined) job.postedAt = postedAt;

    out.push(job);
  }
  return out;
}

/**
 * Build the PCSX search URL for one page.
 *
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {number} [start] - Row offset (0-based).
 * @param {string} [location] - Free-text server-side location filter.
 * @returns {string}
 */
export function buildPcsxUrl(tenant, start = 0, location = '') {
  const params = new URLSearchParams();
  if (tenant.domain) params.set('domain', tenant.domain);
  params.set('query', '');
  params.set('location', location);
  params.set('start', String(start));
  params.set('sort_by', 'timestamp');
  return `https://${tenant.host}/api/pcsx/search?${params.toString()}`;
}

/**
 * Pure normalizer for one `/api/pcsx/search` response. Exported for unit
 * tests. Returns [] for null / {} / {data: null} / non-array positions; rows
 * without a title or an id are dropped.
 *
 * @param {unknown} json
 * @param {string} base - https origin the job links hang off.
 * @param {string} companyName
 * @returns {Array<{title: string, url: string, company: string, location: string, postedAt?: number}>}
 */
export function parsePcsxResponse(json, base, companyName) {
  const positions = /** @type {any} */ (json)?.data?.positions;
  if (!Array.isArray(positions)) return [];

  const out = [];
  for (const p of positions) {
    if (!p || typeof p !== 'object') continue;
    const title = typeof p.name === 'string' ? p.name.trim() : '';
    const pid = p.id != null ? `${p.id}`.trim() : '';
    if (!title || !pid) continue;

    // positionUrl is a site-relative path; anything that resolves off `base`
    // (e.g. "//other.host/x") is ignored in favour of the id-built path.
    let url = '';
    try {
      const fallback = new URL(`/careers/job/${encodeURIComponent(pid)}`, base);
      const fromApi = typeof p.positionUrl === 'string' && p.positionUrl.startsWith('/')
        ? new URL(p.positionUrl, base)
        : null;
      url = (fromApi && fromApi.origin === fallback.origin ? fromApi : fallback).href;
    } catch {
      continue; // lone surrogate in the id, or an unusable base
    }

    /** @type {{title: string, url: string, company: string, location: string, postedAt?: number}} */
    const job = { title, url, company: companyName, location: assembleLocation(p) };
    const postedAt = epochSecondsToMs(p.postedTs) ?? epochSecondsToMs(p.creationTs);
    if (postedAt !== undefined) job.postedAt = postedAt;
    out.push(job);
  }
  return out;
}

/**
 * Page a PCSX tenant's board (see the header comment for limits).
 *
 * @param {any} entry
 * @param {{host: string, domain?: (string|null)}} tenant
 * @param {any} ctx
 * @param {number} maxPages
 */
async function fetchPcsx(entry, tenant, ctx, maxPages) {
  const rootLocation = typeof entry?.eightfold?.location === 'string' ? entry.eightfold.location.trim() : '';
  // Job links: the branded careers host when the entry gives one (display-only,
  // never fetched — same reasoning as canonicalPositionUrl), else the tenant host.
  let base = `https://${tenant.host}`;
  try {
    const branded = new URL(entry.careers_url);
    if (branded.protocol === 'https:') base = branded.origin;
  } catch {
    // no usable careers_url — keep the tenant host
  }

  const budgetMs = Number(ctx?.budgetMs) > 0 ? Number(ctx.budgetMs) : PCSX_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  let cookie = '';
  let timedOut = false;

  /** One page of one location query: parsed jobs, count, and whether the board ended. */
  const fetchPage = async (location, page) => {
    const apiUrl = assertEightfoldUrl(buildPcsxUrl(tenant, page * PAGE_SIZE, location));
    /** @type {Record<string, string>} */
    const headers = { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const res = await fetchResponseWithRetry(ctx, apiUrl, { redirect: 'error', headers }, PCSX_RETRY_POLICY);
    if (!cookie && typeof res?.headers?.getSetCookie === 'function') {
      cookie = res.headers.getSetCookie().map((/** @type {string} */ c) => c.split(';')[0].trim()).filter(Boolean).join('; ');
    }
    const json = /** @type {any} */ (await res.json());
    const count = json?.data?.count;
    const positions = json?.data?.positions;
    return {
      jobs: parsePcsxResponse(json, base, entry.name),
      total: typeof count === 'number' && Number.isFinite(count) ? count : null,
      ended: !Array.isArray(positions) || positions.length < PAGE_SIZE,
      json,
    };
  };

  /** The rest of one location query, from its fetched page 0. */
  const pullQuery = async (location, first) => {
    /** @type {Map<string, any>} url → job; rows shift between pages on a live board */
    const byUrl = new Map();
    for (const job of first.jobs) byUrl.set(job.url, job);
    const total = first.total;
    let ended = first.ended;
    const pages = total === null ? maxPages : Math.min(maxPages, Math.ceil(total / PAGE_SIZE));
    const delayMs = cookie ? PCSX_PAGE_DELAY_MS : PCSX_NO_COOKIE_DELAY_MS;
    let next = 1;
    const worker = async () => {
      while (!ended && next < pages) {
        if (Date.now() > deadline) { timedOut = true; return; }
        const page = next++;
        await sleep(delayMs, ctx);
        const r = await fetchPage(location, page);
        for (const job of r.jobs) byUrl.set(job.url, job);
        if (r.ended) ended = true;
      }
    };
    await Promise.all(Array.from({ length: cookie ? PCSX_CONCURRENCY : 1 }, worker));

    const capped = total !== null && maxPages * PAGE_SIZE < total;
    if (total !== null && byUrl.size < total && (timedOut || capped)) {
      const why = timedOut ? `the ${budgetMs / 1000}s time budget` : `max_pages=${maxPages}`;
      console.error(`⚠️  eightfold: ${entry.name} (PCSX) truncated at ${why} (${byUrl.size} of ${total} jobs) — narrow it with eightfold.location`);
    } else if (total !== null && byUrl.size < total) {
      // Measured on two 2,000+ boards, sequential or not, any sort: the server's
      // page order is not stable, so ~0.5–1.5% of rows come back twice and as
      // many are skipped. A different handful each run; not worth a second pass.
      console.error(`eightfold: ${entry.name} (PCSX) got ${byUrl.size} of ${total} jobs — the API repeated some rows across pages`);
    }
    return report([...byUrl.values()], { total, truncated: timedOut || capped });
  };

  // Page 0 of the root query alone: it yields the total and the visitor
  // cookie the rest reuse. Location slices only past the page cap.
  return sliceCrawl({
    name: `eightfold: ${entry.name} (PCSX)`,
    cap: SLICING.cap ?? MAX_PAGES_CAP * PAGE_SIZE,
    order: SLICING.order,
    probe: async (filters) => {
      const location = filters.location ?? rootLocation;
      const first = await fetchPage(location, 0);
      const locs = first.json?.data?.filterDef?.facets?.locations;
      const values = (Array.isArray(locs) ? locs : [])
        // "Remote" carries a placeholder count (999999 on Microsoft).
        .filter((v) => Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'number' && v[1] < 999999)
        .map(([id, count]) => ({ id, count }));
      return { total: first.total, facets: [{ dim: 'location', values, exclusive: false }], first, location };
    },
    fetchAll: (filters, probed) => pullQuery(probed.location, probed.first),
  });
}

/**
 * Resolve the page cap: a positive integer `max_pages` on the entry, capped
 * at MAX_PAGES_CAP; then narrowed further by ctx.maxPages when the caller is
 * only probing (verify-portals.mjs's health check passes 1).
 *
 * @param {any} entry
 * @param {any} ctx
 * @param {number} [fallback] - page cap when the entry sets none.
 * @returns {number}
 */
function resolveMaxPages(entry, ctx, fallback = DEFAULT_MAX_PAGES) {
  const v = entry?.max_pages;
  const fromEntry = Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : fallback;
  const hint = Number(ctx?.maxPages);
  return Number.isFinite(hint) && hint > 0 ? Math.min(fromEntry, Math.floor(hint)) : fromEntry;
}

/** @type {Provider} */
export default {
  id: 'eightfold',

  detect(entry) {
    try {
      const tenant = resolveTenant(entry);
      return tenant ? { url: buildApiUrl(tenant, 0, PAGE_SIZE) } : null;
    } catch {
      return null;
    }
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`eightfold: cannot derive API URL for ${entry.name}`);

    const maxPages = resolveMaxPages(entry, ctx, MAX_PAGES_CAP);
    const all = [];
    /** @type {number|null} */
    let total = null;

    for (let page = 0; page < maxPages; page++) {
      const start = page * PAGE_SIZE;
      const apiUrl = buildApiUrl(tenant, start, PAGE_SIZE);
      assertEightfoldUrl(apiUrl); // SSRF guard before every fetch
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = /** @type {any} */ (await fetchJsonWithRetry(
          /** @type {any} */ (ctx),
          apiUrl,
          {
            // redirect:'error' prevents SSRF via a server-side redirect; with
            // assertEightfoldUrl above it guarantees the final hostname stays
            // inside *.eightfold.ai.
            redirect: 'error',
            headers: { 'User-Agent': BROWSER_LIKE_USER_AGENT, Accept: 'application/json' },
          },
          RETRY_POLICY,
        ));
      } catch (err) {
        // A PCSX tenant refuses the classic API outright — switch front ends.
        const e = /** @type {any} */ (err);
        if (page === 0 && e?.status === 403 && /Not authorized for PCSX/i.test(`${e?.body ?? ''}`)) {
          return fetchPcsx(entry, tenant, ctx, resolveMaxPages(entry, ctx, PCSX_DEFAULT_MAX_PAGES));
        }
        throw err;
      }

      all.push(...parseEightfoldResponse(json, tenant, entry.name));

      const positions = Array.isArray(json?.positions) ? json.positions : [];
      if (total === null && typeof json?.count === 'number' && Number.isFinite(json.count)) {
        total = json.count;
      }

      // Stop conditions, in the order they can be trusted:
      //   - an empty or short page is the end of the board;
      //   - once we have paged past `count` there is nothing left to ask for.
      // `count` alone is not enough: it is the pre-filter total on some
      // tenants, so a short page has to win.
      if (positions.length === 0 || positions.length < PAGE_SIZE) break;
      if (total !== null && start + PAGE_SIZE >= total) break;
    }

    const capped = total !== null && all.length < total && maxPages * PAGE_SIZE < total;
    if (capped) {
      console.error(`⚠️  eightfold: ${entry.name} truncated at max_pages=${maxPages} (${all.length} of ${total} jobs) — raise max_pages on this entry for more`);
    }

    return report(all, { total, truncated: capped });
  },
};
