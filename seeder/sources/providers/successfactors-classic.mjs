// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// SAP SuccessFactors classic career portal — `https://careerN.successfactors.{com,eu}/career?company=<id>[&site=..&lang=..]`
// or `https://careerN.sapsf.{com,eu,cn}/career?company=<id>`: the older RCM job search that a
// tenant without an RMK/CSB site (successfactors.mjs) still publishes.
//
// The page lists jobs through DWR: its scripts define `careerJobSearchControllerASProxy`, and
// "Search Jobs" calls
//   getInitialJobSearchData({ filterOnly: '', jobAlertId: '', returnToList: '', browserTimeZone })
//   search({ pagination: { currentPage, startRow, endRow, pageSize: 10, totalCount, ... }, sortByColumn, sortOrder })
// -> { payload: { filters: { configs: { filters: [{ fieldName, label }] } },
//                 results: { postings: [{ id, title, postingDate, otherValues }], detailURLPrefix,
//                            options: { pagination: { totalCount, pageSize }, sortByColumn, sortOrder } } } }
// The endpoint answers only inside a browser session (it needs the cookies the page sets), so
// this provider loads the careers page in the browser transport (_browser.mjs), exactly as a
// visitor's browser does, and makes those same proxy calls from the page. A tenant that answers
// the page with a 4xx, a login or no job search is not a board here: fetch() throws and the
// entry should be dropped, never retried with other headers.
//
// A posting has an id, title and date; location only when the tenant shows location columns in
// its results (otherValues, labelled by the filter config: "Location", "City", "Country" ...).
// The detail page shows the same header fields, so it adds no location the row lacks (checked
// live on Oberoi Realty and Axtria, 2026-10-19). postingDate follows the site locale named
// in detailURLPrefix (rcm_site_locale=en_US: MM/DD/YYYY; en_GB and others: DD/MM/YYYY).
//
// A tenant whose classic job pages redirect to an RMK site (HGS, Altimetrik, LTM) belongs to
// successfactors.mjs instead.

import { sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const HOST_RE = /^career\d*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu|cn))$/;
const COMPANY_RE = /^[A-Za-z0-9_-]{1,40}$/;
const PAGE_SIZE = 10; // what the page asks for
const INTER_PAGE_DELAY_MS = 300;
const REPEAT_DELAY_MS = 2_000;
const DEFAULT_MAX_PAGES = 200;
const MAX_PAGES_CAP = 500;
const LOCATION_LABEL_RE = /\b(location|locations|city|cities|town|site|office|state|province|region|country|countries)\b/i;

/**
 * `{ origin, company, pageUrl }` from careers_url, or null. Only https, a careerN SuccessFactors
 * host and a plain company id are accepted, before any request. pageUrl keeps the rest of the
 * query: `site` picks one of a tenant's career sites and `lang` its job language (Narayana
 * Health lists 146 jobs under lang=en_GB and none without it).
 * @param {any} entry
 */
export function resolvePortal(entry) {
  try {
    const u = new URL(entry?.careers_url);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.port || u.username || u.password || !HOST_RE.test(host)) return null;
    if (!/^\/careers?\/?$/.test(u.pathname)) return null;
    const company = u.searchParams.get('company') ?? '';
    if (!COMPANY_RE.test(company)) return null;
    u.hash = '';
    return { origin: `https://${host}`, company, pageUrl: u.href };
  } catch {
    return null;
  }
}


/** Runs in the page: one call on the page's own DWR proxy. Plain data out. */
export async function dwrCall([method, arg, timeoutMs]) {
  const w = /** @type {any} */ (globalThis);
  const proxy = w.careerJobSearchControllerASProxy;
  if (!proxy || typeof proxy[method] !== 'function') {
    // A company id SuccessFactors does not know answers 200 with a bare "An error occurred" page.
    const sys = String(w.document?.querySelector?.('.sysmsg.error')?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    return { error: `no careerJobSearchControllerASProxy.${method} on the page (title "${w.document?.title ?? ''}"${sys ? `, tenant error "${sys}"` : ''})`, noProxy: true };
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ error: `DWR ${method} timed out` }), timeoutMs);
    const fail = msg => { clearTimeout(timer); resolve({ error: `DWR ${method}: ${String(msg)}` }); };
    proxy[method](arg, {
      callback: data => { clearTimeout(timer); resolve({ data: JSON.parse(JSON.stringify(data ?? null)) }); },
      errorHandler: fail,
      exceptionHandler: fail,
    });
  });
}

async function call(ctx, method, arg) {
  const r = await ctx.evaluate(dwrCall, [method, arg, 30_000]);
  if (r?.error) throw new Error(`successfactors-classic: ${r.error}`);
  return r?.data;
}

/**
 * Posting dates for one page: "10/17/2026" or "19/10/2026", also with "." or "-". `locale` is
 * the site locale (en_US: month first; any other: day first); without one, day first only when
 * a row's first part is > 12. A row that contradicts the locale wins. Exported for tests.
 * @param {unknown[]} values
 * @param {string} [locale]
 * @returns {(number | undefined)[]}
 */
export function parsePostingDates(values, locale) {
  const parts = values.map(v => /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(v ?? '').trim()));
  const dayFirst = parts.some(m => m && Number(m[1]) > 12)
    || (Boolean(locale) && !/_US$/i.test(String(locale)) && !parts.some(m => m && Number(m[2]) > 12));
  return parts.map(m => {
    if (!m) return undefined;
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const [day, month] = dayFirst ? [a, b] : [b, a];
    if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
    return Date.UTC(y, month - 1, day);
  });
}

/** fieldId ('filter3', 'location_obj') -> label, from the filter config. */
function filterLabels(payload) {
  const map = new Map();
  const list = payload?.filters?.configs?.filters;
  for (const f of Array.isArray(list) ? list : []) {
    if (typeof f?.fieldName !== 'string' || typeof f?.label !== 'string') continue;
    map.set(f.fieldName.replace(/^customFilter_/, ''), f.label);
  }
  return map;
}

// A value is plain text, or a JSON array that carries its own label:
// '["Location",1,"Bangalore, ..."]', '["Posting Country","Argentina"]'.
function readValue(v) {
  const raw = typeof v?.longVal === 'string' && v.longVal ? v.longVal : typeof v?.shortVal === 'string' ? v.shortVal : '';
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length >= 2) {
        const text = [...arr].reverse().find(x => typeof x === 'string');
        return { label: typeof arr[0] === 'string' ? arr[0] : '', text: text === arr[0] ? '' : text ?? '' };
      }
    } catch { /* plain text that starts with [ */ }
  }
  return { label: '', text: raw.endsWith('...') ? '' : raw }; // a cut shortVal is worse than none
}

const RANK = label => (/city|cities|town/i.test(label) ? 0 : /country|countries/i.test(label) ? 2 : 1);

/** "Ratnagiri, Maharashtra": the row's location columns, most specific first. Exported for tests. */
export function rowLocation(row, labels) {
  const found = [];
  for (const v of (Array.isArray(row?.otherValues) ? row.otherValues.flat() : [])) {
    const { label: own, text } = readValue(v);
    const label = own || labels.get(v?.fieldId) || '';
    const value = decodeEntities(text).trim();
    if (value && LOCATION_LABEL_RE.test(label)) found.push({ rank: RANK(label), value });
  }
  const seen = new Set();
  return found.sort((a, b) => a.rank - b.rank).map(f => f.value)
    .filter(v => !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase())).join(', ');
}

/**
 * Normalize one DWR answer. `labels` comes from the first page. Exported for tests.
 * @param {any} data
 * @param {string} companyName
 * @param {{origin:string, company:string}} portal
 * @param {Map<string,string>} [labels]
 */
export function parseClassicPage(data, companyName, portal, labels) {
  const payload = data?.payload ?? data;
  const results = payload?.results;
  if (results == null || typeof results !== 'object') throw new Error(`successfactors-classic: expected { payload: { results } }, got keys [${Object.keys(Object(payload)).join(', ')}]`);
  const rows = results.postings ?? [];
  if (!Array.isArray(rows)) throw new Error(`successfactors-classic: expected results.postings to be an array, got ${typeof rows}`);
  const lbl = labels ?? filterLabels(payload);
  const prefix = typeof results.detailURLPrefix === 'string' && results.detailURLPrefix.startsWith('/career?')
    ? results.detailURLPrefix
    : `/career?career_ns=job_listing&company=${portal.company}&navBarLevel=JOB_SEARCH&career_job_req_id=`;
  const locale = /rcm(?:_|%5f)site(?:_|%5f)locale=([A-Za-z]{2}(?:_|%5f)[A-Za-z]{2})/i.exec(prefix)?.[1].replace(/%5f/i, '_');
  const dates = parsePostingDates(rows.map(r => r?.postingDate), locale);
  const jobs = [];
  rows.forEach((row, i) => {
    const title = typeof row?.title === 'string' ? decodeEntities(row.title).trim() : '';
    const id = row?.id == null ? null : safeEncodeURIComponent(String(row.id));
    if (!title || !id) return;
    jobs.push({
      title,
      url: `${portal.origin}${prefix}${id}`,
      company: companyName,
      location: rowLocation(row, lbl),
      postedAt: dates[i],
    });
  });
  const pag = results.options?.pagination ?? {};
  return {
    jobs, rows: rows.length, labels: lbl,
    total: typeof pag.totalCount === 'number' ? pag.totalCount : typeof results.postingCount === 'number' ? results.postingCount : null,
    pagination: pag, sortByColumn: results.options?.sortByColumn ?? 'JOB_POSTING_DATE', sortOrder: results.options?.sortOrder ?? 'DESC',
  };
}

async function walk(entry, ctx, portal) {
  if (typeof ctx.landing?.status === 'number' && ctx.landing.status >= 400) {
    throw Object.assign(new Error(`successfactors-classic: ${entry.name} answered HTTP ${ctx.landing.status}; not a board`), { status: ctx.landing.status });
  }
  if (ctx.landing?.url && !resolvePortal({ careers_url: ctx.landing.url })) {
    throw new Error(`successfactors-classic: ${entry.name} sent the page to ${ctx.landing.url} (a login or another site); not a board`);
  }
  const v = entry?.max_pages;
  const ctxMax = Number(ctx?.maxPages);
  const pagesToFetch = Math.min(Number.isInteger(v) && v > 0 ? Math.min(v, MAX_PAGES_CAP) : DEFAULT_MAX_PAGES, ctxMax > 0 ? ctxMax : Infinity);
  const name = entry.name || portal.company;

  const first = parseClassicPage(await call(ctx, 'getInitialJobSearchData',
    { filterOnly: '', jobAlertId: '', returnToList: '', browserTimeZone: 'Asia/Calcutta' }), name, portal);
  const jobs = [];
  const seen = new Set();
  const add = list => { let n = 0; for (const j of list) if (!seen.has(j.url)) { seen.add(j.url); jobs.push(j); n++; } return n; };
  add(first.jobs);
  const total = first.total;
  const pageSize = Number(first.pagination.pageSize) || PAGE_SIZE;
  let finished = first.rows < pageSize || (total !== null && first.rows >= total);
  let repeated = false;

  // ponytail: one tenant, one page at a time with a pause, the page's own page size.
  for (let page = 2; !finished && page <= pagesToFetch; page++) {
    await sleep(INTER_PAGE_DELAY_MS, ctx);
    let parsed;
    try {
      parsed = parseClassicPage(await call(ctx, 'search', {
        pagination: { ...first.pagination, currentPage: page, startRow: (page - 1) * pageSize + 1, endRow: page * pageSize, pageSize, totalCount: total ?? 0 },
        sortByColumn: first.sortByColumn, sortOrder: first.sortOrder,
      }), name, portal, first.labels);
    } catch (err) {
      if (ctx?.maxPages) throw err;
      console.warn(`⚠️ successfactors-classic: ${entry.name} stopped at page ${page} (${err?.message}); keeping ${jobs.length} jobs`);
      finished = true;
      break;
    }
    const fresh = add(parsed.jobs);
    // Seen live once (PI Industries): the walk ended at 10 of 58, a page answering short or
    // with nothing new although the total says more remain. Ask for it once more after a
    // pause before calling the board done.
    if ((fresh === 0 || parsed.rows < pageSize) && !repeated && total !== null && jobs.length < total) {
      repeated = true;
      await sleep(REPEAT_DELAY_MS, ctx);
      page--;
      continue;
    }
    if (parsed.rows < pageSize || fresh === 0 || (total !== null && page * pageSize >= total)) finished = true;
  }
  if (!finished && !ctx?.maxPages) {
    console.warn(`⚠️ successfactors-classic: ${entry.name} has ${total} postings but max_pages stopped the walk at ${jobs.length} — raise max_pages on this entry`);
  }
  if (total !== null) Object.assign(jobs, { total_reported: total });
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'successfactors-classic',

  detect(entry) {
    const portal = resolvePortal({ careers_url: entry?.careers_url });
    return portal ? { url: portal.pageUrl } : null;
  },

  async fetch(entry, ctx) {
    const portal = resolvePortal(entry);
    if (!portal) throw new Error(`successfactors-classic: ${entry?.name} needs a careers_url like https://career10.successfactors.com/career?company=<id>`);
    if (typeof ctx?.evaluate === 'function') return walk(entry, ctx, portal);
    // A plain HTTP ctx: open the careers page in a browser for this tenant, as a visitor does.
    const { makeBrowserCtx } = await import('./_browser.mjs');
    const browser = await makeBrowserCtx(portal.pageUrl);
    try {
      return await walk(entry, { ...browser.ctx, maxPages: ctx?.maxPages, sleep: ctx?.sleep }, portal);
    } finally {
      await browser.close().catch(() => {});
    }
  },
};
