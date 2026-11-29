// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { decodeEntities } from './_html-entities.mjs';
import { fetchJsonWithRetry, fetchTextWithRetry, sleep } from './_http.mjs';

// SAP SuccessFactors provider — Recruiting Marketing (RMK, ex-jobs2web) career
// sites (Career Site Builder's branded job boards). These are the portals big
// German industrials run at their own domains (jobs.zf.com, jobs.schaeffler.com,
// jobs.hensoldt.net, jobs.sap.com, …) — all served by the same SF RMK backend.
//
// The RMK backend exposes a public, no-auth job-list fragment endpoint:
//   GET {origin}/tile-search-results/?startrow={N}
// It returns an HTML fragment (not JSON) of <li class="job-tile job-id-{id}">
// blocks, each carrying data-url (job path), the title link, and — when the
// tenant configures it — a rendered city field. We parse those out; the scanner
// contract only needs {title, url, company, location, postedAt}.
//
// Pagination: startrow is a plain row offset, and page size is tenant-specific
// (Schaeffler serves 100/page, most others 25). We never assume a page size —
// each loop advances startrow by the number of tiles actually returned, and a
// per-id dedup set guards against overlap or a server that ignores the offset.
//
// Detection: branded RMK hosts (jobs.zf.com) contain no "successfactors" string,
// so detect() only auto-claims literal *.successfactors.eu/.com and jobs2web
// URLs. The branded portals are wired up with an explicit `provider:
// successfactors` in portals.yml (which bypasses detect()); `api:` may override
// careers_url when the public careers_url isn't the RMK origin.
//
// RMK carries no posting date in the list fragment, so postedAt is always
// omitted (consumers treat an absent date as "unknown", never as stale).
//
// ── CSB (Career Site Builder) variant ────────────────────────────────────────
// Newer SF tenants run the Career Site Builder "unified" search (jobs2web's
// searchResultsUnify.js). Their /tile-search-results/ endpoint returns only a
// 16-byte empty <!DOCTYPE html> shell — the jobs are loaded client-side from a
// JSON API instead:
//   POST {origin}/services/recruiting/v1/jobs
//   Content-Type: application/json
//   {"keywords":"","locale":"de_DE","location":"","pageNumber":0,"sortBy":"date"}
//   → {"jobSearchResult":[{"response":{id,unifiedStandardTitle,unifiedUrlTitle,
//        jobLocationShort:[…],unifiedStandardStart:"6/18/26",…}}], "totalJobs":N}
// 10 results/page; pageNumber is 0-based. The detail URL the site itself builds
// (from searchResultsUnify.js) is {origin}/job/{urlTitle}/{id}-{locale}.
//
// CRITICAL — locale gating: the API only returns a posting under a locale it was
// published in (each record carries `supportedLocales`). The same tenant reports
// wildly different totals per locale — MAN: de_DE=601 but en_US=8; TRATON: en_US
// only; Hexagon: en_GB only (de_DE/en_US both 0). A hardcoded locale would miss
// entire tenants, so we DISCOVER each tenant's advertised locales from the
// language switcher on {origin}/search/ (the `locale=xx_XX` links), query every
// one, and dedup by job id. CSB carries a real posting date, so postedAt is set.
//
// `sfVariant: table` selects the classic /search/ table (no tile endpoint; see parseTable).
// Strategy selection: `sfVariant: csb` on the portal entry forces CSB directly;
// otherwise the RMK tile path runs first and, only if it yields zero postings
// (the empty-shell signature), we fall back to CSB automatically.
//
// ── Scoping and time budget (entry keys) ─────────────────────────────────────
//   sfLocation: "India"  server-side location search. RMK sends it as
//                        `locationsearch=`, CSB as the body's `location`. A big
//                        RMK board (EY: 8,000+ postings against the 200-page
//                        cap) is only pulled whole when scoped like this.
//   sfFacets: {"custCountryRegion": ["India"]}
//                        CSB only: passed through as the body's `facetFilters`.
//                        Field ids are per tenant (HCLTech custCountryRegion,
//                        Wipro jobLocationCountry) and are the keys of the API
//                        rows themselves. HCLTech answers 0 to a free-text
//                        `location`, so a facet is the only way to scope it.
// The caller kills the scan at 300 s and nothing is printed before the end, so
// both strategies stop asking for pages at BUDGET_MS and return what they have.
// CSB pages are 10 rows and cannot be enlarged, so after page 0 reports the
// total, the rest of a locale is fetched CSB_CONCURRENCY pages at a time.
//
// CSB paging is not stable on big tenants: the search backend answers from two
// replicas that break ties differently, so one page number is one of two row
// sets, picked at random per request (a session cookie does not pin it). A
// single walk therefore repeats some ids and misses as many — 6-10% on
// HCLTech/Wipro with `sortBy: "date"`, 22% with the unsorted order. So: sort by
// date (the widget's "Most Recent"; its only other value is "" = relevance —
// the "recent" this module used to send is not a value and left rows unsorted),
// which confines the shuffle to same-day ties, and when a walk comes back
// short of `totalJobs` walk the locale once more (CSB_MAX_PASSES).

const MAX_PAGES = 200; // safety cap on request count (RMK tile pagination)
const MAX_JOBS = 20000; // cap total postings pulled per site (both strategies)
const BUDGET_MS = 240_000; // stop paging here; the caller's hard kill is at 300 s

// CSB knobs.
const CSB_PAGE_SIZE = 10; // fixed by the /services/recruiting/v1/jobs API
const CSB_MAX_PAGES_PER_LOCALE = 2000; // safety cap per locale (100*10 = 1000 postings)
const CSB_CONCURRENCY = 6; // parallel page requests within one locale
const CSB_MAX_PASSES = 2; // walks of one locale: the second only when the first came back short
const CSB_MAX_LOCALES = 16; // guard against a tenant advertising an absurd locale list
// Locales tried when /search/ discovery yields nothing (fetch failed / markup
// changed). de_DE + en_US cover the DACH targets this provider is aimed at.
const CSB_DEFAULT_LOCALES = ['de_DE', 'en_US'];
// Query order: the DACH-relevant, usually job-rich locales first, so a bounded
// probe (max_pages:1) hits real postings early and dedup keeps a sensible URL
// locale for jobs published in several languages.
const CSB_LOCALE_PRIORITY = ['de_DE', 'en_US', 'en_GB', 'en_EN'];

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
  // Preserve a brand/tenant path prefix when the configured URL carries one —
  // some holding companies run several acquired brands off one shared RMK
  // instance, disambiguated by a path segment instead of a separate domain
  // (e.g. careers.nemetschek.com/Bluebeam/ vs. .../Vectorworks/). Strip a
  // trailing known-endpoint segment — /search/ (the page tenants commonly
  // configure as careers_url), or one of the API paths this module itself
  // builds below (/tile-search-results/, /services/recruiting/v1/jobs), in
  // case an `api:` override points straight at one — plus any trailing
  // slash, so all of those collapse to the same brand-scoped base instead of
  // doubling the endpoint segment onto itself. Single-domain tenants (the
  // common case) have an empty pathname, so base === origin unchanged.
  const path = u.pathname
    .replace(/\/(?:search|tile-search-results|services\/recruiting\/v1\/jobs)\/?$/i, '')
    .replace(/\/+$/, '');
  const base = u.origin + path;
  return {
    origin: u.origin,
    base,
    tileApi: `${base}/tile-search-results/`,
    // jobBase stays origin-only: RMK tile data-url paths for a brand-scoped
    // tenant already carry the brand segment (confirmed against Nemetschek's
    // /Bluebeam/tile-search-results/ output), so prefixing base here would
    // double it up.
    jobBase: u.origin,
    jobsApi: `${base}/services/recruiting/v1/jobs`,
    searchPage: `${base}/search/`,
  };
}

/** @param {string} s */
function clean(s) {
  return decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// RMK job paths encode the city as the leading slug segment:
//   /job/{City-Words}-{Title-Words}-{reqCode}/{id}/
// When the tenant doesn't render a dedicated city field we recover the city by
// stripping the title (and trailing code) off the front slug. We anchor on the
// first two title words — a prefix the slug always reproduces verbatim, unlike
// the title's tail where punctuation like "(m/w/d)" gets mangled.
/** @param {string} dataUrl @param {string} title */
export function cityFromSlug(dataUrl, title) {
  let path;
  try {
    path = decodeURIComponent(dataUrl);
  } catch {
    path = dataUrl;
  }
  const m = path.match(/\/job\/([^/]+)\//);
  if (!m) return '';
  const slug = m[1].toLowerCase();
  const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!words || !words.length) return '';
  // Anchor on the first two title words, but allow ANY run of non-alphanumerics
  // between them — in the slug those words may be joined by "-", "-amp-" (a
  // decoded "&"), or several hyphens, none of which survive the title's word
  // split. A rigid "word-word" anchor would miss "Program & Release" → "program-&amp;-release".
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let anchorRe;
  try {
    anchorRe = new RegExp(words.slice(0, 2).map(esc).join('[^\\p{L}\\p{N}]+'), 'u');
  } catch {
    return '';
  }
  const hit = slug.match(anchorRe);
  if (!hit || hit.index === undefined || hit.index <= 0) return '';
  return slug
    .slice(0, hit.index)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

// Parse one page fragment into raw {id, title, url, city} records.
// Each posting renders three responsive copies (desktop/tablet/mobile) inside
// one <li>; a single <li> per id means the top-level dedup already collapses
// them, and within a block the first match of each field wins.
/** @param {string} htmlText @param {string} jobBase */
export function parseTiles(htmlText, jobBase) {
  const out = [];
  const tileRe = /<li class="job-tile job-id-(\d+)\b[\s\S]*?<\/li>/g;
  let t;
  while ((t = tileRe.exec(htmlText)) !== null) {
    const id = t[1];
    const block = t[0];
    const urlM = block.match(/data-url="([^"]+)"/);
    if (!urlM) continue;
    const titleM = block.match(/class="jobTitle-link[^"]*"[^>]*>([\s\S]*?)<\/a>/);
    const title = titleM ? clean(titleM[1]) : '';
    if (!title) continue;
    // data-url is an HTML attribute, so a literal "&" in the path arrives as
    // &amp;. Decode entities (but not percent-encoding — %28 etc. stays) before
    // both URL building and slug parsing, so the "amp" of &amp; can't leak into
    // the recovered city.
    const path = decodeEntities(urlM[1]);
    // Anchor on id="…-section-city-value"> — the value div. The sibling label
    // span references the same id via aria-describedby, so a looser match would
    // swallow the "City" label text too.
    // Tenants name the field differently: most render `city`, some (Mastek)
    // only `location` — and those put no city in the slug either, so without
    // it the location was empty. City wins when a tile has both.
    const cityM =
      block.match(/id="[^"]*-section-city-value">([\s\S]*?)<\/div>/) ||
      block.match(/id="[^"]*-section-location-value">([\s\S]*?)<\/div>/);
    const city = (cityM && clean(cityM[1])) || cityFromSlug(path, title);
    const url = /^https?:\/\//i.test(path) ? path : jobBase + (path.startsWith('/') ? path : '/' + path);
    out.push({ id, title, url, location: city });
  }
  return out;
}

// ── CSB helpers ──────────────────────────────────────────────────────────────

// Pull the tenant's advertised locales from the {origin}/search/ page. The CSB
// language switcher renders them as `/search/?q=&startrow=0&locale=xx_XX` links
// (HTML-escaped, so `&amp;` — the regex just anchors on `locale=`). Returns a
// de-duped, priority-ordered list; empty when the markup carries none.
/** @param {string} html */
export function extractLocales(html) {
  const found = new Set();
  const re = /locale=([a-z]{2}_[A-Z]{2})\b/g;
  let m;
  while ((m = re.exec(html)) !== null) found.add(m[1]);
  const all = [...found];
  const prio = (loc) => {
    const i = CSB_LOCALE_PRIORITY.indexOf(loc);
    return i === -1 ? CSB_LOCALE_PRIORITY.length : i;
  };
  all.sort((a, b) => prio(a) - prio(b) || a.localeCompare(b));
  return all.slice(0, CSB_MAX_LOCALES);
}

// CSB posting dates are rendered in the query locale's short format: US tenants
// send M/D/YY with slashes ("6/18/26"), European (de_DE) tenants send D.M.YY
// with dots ("20.11.23"). Infer the field order from the separator, treat a
// 2-digit year as 20YY, and return epoch ms. Anything unexpected yields
// undefined so a consumer sees "unknown date" rather than a bogus timestamp.
/** @param {unknown} raw */
export function parseCsbDate(raw) {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  let a, b, year;
  let slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  let dot = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (slash) {
    // M/D/Y
    [, a, b, year] = slash;
  } else if (dot) {
    // D.M.Y — swap to month/day
    [, b, a, year] = dot;
  } else {
    return undefined;
  }
  const month = Number(a);
  const day = Number(b);
  let y = Number(year);
  if (y < 100) y += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(y, month - 1, day);
  return Number.isFinite(ms) ? ms : undefined;
}

// jobLocationShort is an array of strings like "Karlovy Vary, CZE, 36004<br/>"
// (one per work location). Strip the trailing <br/> and any other markup, drop
// empties, and join multiple locations with " / ".
/** @param {unknown} raw */
export function cleanCsbLocation(raw) {
  const parts = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const cleaned = [];
  for (const p of parts) {
    // "Timisoara, ROU-TIM, ROU, " — an absent postcode leaves a dangling comma.
    const s = clean(String(p)).replace(/[\s,]+$/, '');
    if (s && !cleaned.includes(s)) cleaned.push(s);
  }
  return cleaned.join(' / ');
}

// Some CSB tenants (HCLTech) leave jobLocationShort unset and carry the place
// only in their own custom fields (custprimecity, custCountryRegion).
// ponytail: matches custom fields by key name (city, then country); give a
// tenant an explicit field list on its entry if one names them differently.
/** @param {Record<string, unknown>} r */
export function csbFallbackLocation(r) {
  const pick = (re) =>
    Object.keys(r)
      .filter((k) => re.test(k))
      .flatMap((k) => r[k])
      .map((v) => (typeof v === 'string' ? clean(v) : ''))
      .filter((v) => v && !/^others?$/i.test(v)); // "Others" is a placeholder city
  return [...new Set([...pick(/city/i), ...pick(/country/i)])].join(', ');
}

// Map one CSB jobs-API response to raw {id, title, url, location, postedAt}.
// Records nest the useful fields under `.response`; a record without an id or a
// title is skipped (can't build a stable dedup key or a meaningful listing).
/** @param {any} json @param {{origin:string, base?:string}} cfg @param {string} locale */
export function parseCsbJobs(json, cfg, locale) {
  const list = Array.isArray(json?.jobSearchResult) ? json.jobSearchResult : [];
  const out = [];
  for (const item of list) {
    const r = item?.response;
    if (!r) continue;
    const id = r.id != null ? String(r.id) : '';
    const title = clean(String(r.unifiedStandardTitle || r.jobTitle || ''));
    if (!id || !title) continue;
    // The site builds the slug from urlTitle/unifiedUrlTitle. The slug is purely
    // cosmetic — the server keys only on the {id}-{locale} tail (a stub slug
    // resolves the same posting) — but tenants render it inconsistently: some
    // percent-encode it ("Oper%C3%A1tor-…"), others leave HTML entities in
    // ("Mergers-&amp;-Acquisitions"). Decode entities, then drop the URL-
    // structural chars (& ? #) a raw entity would otherwise inject into the
    // path, leaving any existing %XX escapes untouched.
    const slug = decodeEntities(String(r.unifiedUrlTitle || r.urlTitle || 'job'))
      .replace(/[?#&]+/g, '-')
      .replace(/-{2,}/g, '-');
    const url = `${cfg.base || cfg.origin}/job/${slug}/${id}-${locale}`;
    out.push({
      id,
      title,
      url,
      location: cleanCsbLocation(r.jobLocationShort) || csbFallbackLocation(r),
      postedAt: parseCsbDate(r.unifiedStandardStart),
    });
  }
  return out;
}

// Clock for the time budget; a test ctx may supply its own.
const now = (ctx) => (typeof ctx?.now === 'function' ? ctx.now() : Date.now());

/** Resolve the per-locale page cap: positive integer `max_pages`, else default. */
function resolveCsbMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, CSB_MAX_PAGES_PER_LOCALE);
  return CSB_MAX_PAGES_PER_LOCALE;
}

// CSB strategy: discover locales, paginate the JSON jobs API per locale, dedup
// by id across locales+pages. Page 0 goes alone and its `totalJobs` bounds the
// rest, which CSB_CONCURRENCY workers pull in parallel; an empty/short page or
// the time budget also stops them. Rows are newest first, so a pull cut short
// keeps the most recent postings.
//
// `probe: true` marks the post-RMK fallback probe: RMK already answered (the
// board is reachable, just empty of tiles), so an all-locales CSB failure must
// NOT read as a dead board — return [] instead of throwing.
/** @param {import('./_types.js').PortalEntry} entry @param {any} cfg @param {import('./_types.js').Context} ctx @param {{probe?: boolean, deadline?: number}} [opts] */
async function fetchCsb(entry, cfg, ctx, keyword, { probe = false, deadline = Infinity } = {}) {
  let locales = CSB_DEFAULT_LOCALES;
  try {
    const html = await ctx.fetchText(cfg.searchPage, { redirect: 'error', headers: { accept: 'text/html' } });
    const discovered = extractLocales(html);
    if (discovered.length) locales = discovered;
  } catch {
    // Discovery is best-effort; fall back to the default locale set.
  }

  const maxPages = resolveCsbMaxPages(entry);
  const jobs = [];
  const seen = new Set();
  // When EVERY locale fails without a single successful request the board is
  // unreachable, not empty — THROW so scan/portal-health record a failure
  // instead of "live but empty" (meituan/tencent idiom). The FIRST failure is
  // retained and surfaced: later locales usually fail for the same root cause,
  // and keeping the first makes the thrown error deterministic.
  let succeededOnce = false;
  let firstErr = null;

  const location = typeof entry.sfLocation === 'string' ? entry.sfLocation : '';
  const facets = entry.sfFacets && typeof entry.sfFacets === 'object' ? entry.sfFacets : null;
  const rawCount = (json) => (Array.isArray(json?.jobSearchResult) ? json.jobSearchResult.length : 0);

  for (const locale of locales) {
    if (jobs.length >= MAX_JOBS) break;
    const request = (page) => [cfg.jobsApi, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        keywords: keyword || '', locale, location, pageNumber: page, sortBy: 'date',
        ...(facets && { facetFilters: facets }),
      }),
    }];
    let first;
    try {
      // Retried like every other page: a timeout here would otherwise drop the
      // whole locale and read as an empty board. A refused redirect (the
      // legacy-tenant signature) is not retried, so the probe stays quick.
      first = await fetchJsonWithRetry(ctx, ...request(0));
    } catch (err) {
      firstErr ??= err;
      continue; // this locale failed (e.g. 307 legacy redirect) — try the next
    }
    succeededOnce = true;
    const total = typeof first?.totalJobs === 'number' ? first.totalJobs : null;
    // Pages to ask for: the reported total when there is one, never past the
    // per-locale page cap or what is left of MAX_JOBS.
    const end = Math.min(
      maxPages,
      total === null ? maxPages : Math.ceil(total / CSB_PAGE_SIZE),
      Math.ceil((MAX_JOBS - jobs.length) / CSB_PAGE_SIZE),
    );
    const target = total === null ? Infinity : Math.min(total, end * CSB_PAGE_SIZE);
    const localeIds = new Set();
    let halted = false; // time budget or a failed page: no further requests

    for (let pass = 0; pass < CSB_MAX_PASSES && !halted; pass++) {
      /** @type {any[]} */
      const pages = pass === 0 ? [first] : [];
      // Page-fullness checks use the raw response count, not the parsed rows:
      // parseCsbJobs drops id/title-less records, and a full API page with a
      // few dropped records would otherwise look "short" and stop pagination
      // before reaching later pages that still hold valid jobs.
      let done = pass === 0 && rawCount(first) < CSB_PAGE_SIZE;
      let next = pages.length;
      const worker = async () => {
        while (!done && !halted && next < end) {
          if (now(ctx) >= deadline) {
            console.error(`⚠️  successfactors: ${entry.name} stopped at the time budget, pass ${pass + 1}, ${next} of ${end} pages (${locale})`);
            halted = true;
            return;
          }
          const page = next++;
          try {
            const json = await fetchJsonWithRetry(ctx, ...request(page));
            pages[page] = json;
            if (rawCount(json) < CSB_PAGE_SIZE) done = true; // short or empty page: the end
          } catch (err) {
            firstErr ??= err;
            if (!halted) console.error(`⚠️  successfactors: ${entry.name} page ${page + 1} of ${end} failed (${locale}), keeping what was fetched: ${err?.message}`);
            halted = true; // retries exhausted — stop asking, keep the pages we have
          }
        }
      };
      await Promise.all(Array.from({ length: CSB_CONCURRENCY }, worker));

      // Emit in page order whatever order the responses landed in.
      const had = localeIds.size;
      for (const json of pages) {
        if (!json) continue;
        for (const row of parseCsbJobs(json, cfg, locale)) {
          localeIds.add(row.id);
          if (seen.has(row.id) || jobs.length >= MAX_JOBS) continue;
          seen.add(row.id);
          const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
          if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
          jobs.push(job);
        }
      }
      // Walk again only while ids are still missing and the last walk found some.
      if (localeIds.size >= target || localeIds.size === had) break;
    }
  }
  if (!probe && !succeededOnce && firstErr) throw firstErr;
  return jobs;
}

// RMK strategy: the original /tile-search-results/ HTML-fragment scraper.
/** @param {import('./_types.js').PortalEntry} entry @param {any} cfg @param {import('./_types.js').Context} ctx */
async function fetchRmk(entry, cfg, ctx, keyword, deadline = Infinity) {
  const jobs = [];
  const seen = new Set();
  let startrow = 0;
  let pageSize = 0;
  const scope = typeof entry.sfLocation === 'string' && entry.sfLocation
    ? '&locationsearch=' + encodeURIComponent(entry.sfLocation)
    : '';
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0) {
      if (now(ctx) >= deadline) {
        console.error(`⚠️  successfactors: ${entry.name} stopped at the time budget after ${page} pages (${jobs.length} jobs)`);
        break;
      }
      await sleep(250, ctx);
    }
    // Retried: one timed-out page must not discard a hundred good ones.
    const tileUrl = `${cfg.tileApi}?startrow=${startrow}${keyword ? "&q=" + encodeURIComponent(keyword) : ""}${scope}`;
    let tiles = [];
    // An empty page after good ones is usually throttling, not the end of the list
    // (it made whole boards look shrunk and tripped the freshness brake): retry twice.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(2000 * attempt, ctx);
      const htmlText = await fetchTextWithRetry(ctx, tileUrl, { redirect: 'error', headers: { accept: 'text/html' } });
      tiles = parseTiles(htmlText, cfg.jobBase);
      if (tiles.length > 0 || page === 0) break;
    }
    if (tiles.length === 0) break;

    let fresh = 0;
    for (const tile of tiles) {
      if (seen.has(tile.id)) continue;
      seen.add(tile.id);
      fresh++;
      jobs.push({
        title: tile.title,
        url: tile.url,
        company: entry.name,
        location: tile.location,
      });
    }
    // No new ids this page → server ignored the offset (or we've looped). Stop.
    if (fresh === 0) break;
    if (jobs.length >= MAX_JOBS) break;
    // A location-scoped search ends at its own total, and past it the server answers with
    // the UNFILTERED board (Nestle India: 32 India rows, then Arlington/Bridgewater/...
    // leaked in as 9 more). Pages are fixed-size, so a short page is the last real one.
    if (!pageSize) pageSize = tiles.length;
    if (scope && tiles.length < pageSize) break;
    startrow += tiles.length;
  }
  // The cap is checked between pages, so the last page can overshoot it.
  return jobs.slice(0, MAX_JOBS);
}

// ── Classic search-table variant (sfVariant: "table") ───────────────────────
// Older j2w career sites (careers.tatamotors.com) have no /tile-search-results/
// (it 302s to an error page); /search/?startrow=N renders a <table> of
// <tr class="data-row"> rows, 25 per page, ~6 pages for a few hundred jobs.
/** @param {string} htmlText @param {string} jobBase */
export function parseTable(htmlText, jobBase) {
  const out = [];
  const rowRe = /<tr class="data-row">[\s\S]*?<\/tr>/g;
  let r;
  while ((r = rowRe.exec(htmlText)) !== null) {
    const a = r[0].match(/<a href="([^"]+)" class="jobTitle-link">([\s\S]*?)<\/a>/);
    if (!a) continue;
    const loc = r[0].match(/class="colLocation[\s\S]*?<span class="jobLocation">([\s\S]*?)<\/span>/);
    const path = decodeEntities(a[1]);
    const id = (path.match(/\/(\d+)\/?$/) || [])[1] || path;
    out.push({ id, title: clean(a[2]), url: jobBase + path, location: loc ? clean(loc[1]) : '' });
  }
  return out;
}

async function fetchTable(entry, cfg, ctx, deadline = Infinity) {
  const jobs = [];
  const seen = new Set();
  for (let startrow = 0, page = 0; page < MAX_PAGES && now(ctx) < deadline; page++) {
    if (page > 0) await sleep(250, ctx);
    const htmlText = await fetchTextWithRetry(ctx, `${cfg.searchPage}?q=&locale=en_US&startrow=${startrow}`, { headers: { accept: 'text/html' } });
    const rows = parseTable(htmlText, cfg.jobBase);
    const fresh = rows.filter((j) => !seen.has(j.id));
    if (fresh.length === 0) break;
    for (const j of fresh) {
      seen.add(j.id);
      jobs.push({ title: j.title, url: j.url, company: entry.name, location: j.location });
    }
    startrow += rows.length;
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'successfactors',

  detect(entry) {
    const url = entry.api || entry.careers_url || '';
    if (/successfactors\.(eu|com)|jobs2web\.com/i.test(url)) return { url };
    return null;
  },

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`successfactors: cannot resolve origin for ${entry.name}`);

    const keywords = Array.isArray(entry.keywords) && entry.keywords.length ? entry.keywords : [''];
    const allJobs = [];
    const seenUrls = new Set();
    const isCsb = String(entry.sfVariant || '').toLowerCase() === 'csb';
    const deadline = now(ctx) + BUDGET_MS; // one budget for the whole pull

    for (const keyword of keywords) {
      if (allJobs.length >= MAX_JOBS) break;
      let jobs = [];
      if (String(entry.sfVariant || '').toLowerCase() === 'table') {
        jobs = await fetchTable(entry, cfg, ctx, deadline);
      } else if (isCsb) {
        jobs = await fetchCsb(entry, cfg, ctx, keyword, { deadline });
      } else {
        jobs = await fetchRmk(entry, cfg, ctx, keyword, deadline);
        if (jobs.length === 0) {
          jobs = await fetchCsb(entry, cfg, ctx, keyword, { probe: true, deadline });
        }
      }
      for (const job of jobs) {
        if (!seenUrls.has(job.url)) {
          seenUrls.add(job.url);
          allJobs.push(job);
        }
      }
    }
    return allJobs.slice(0, MAX_JOBS);
  }
};
