// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Jio (Reliance Jio / Jio Platforms) provider — careers.jio.com, a
// server-rendered ASP.NET WebForms site with no JSON API. Single company on a
// fixed host: reachable only by an explicit `provider: jio`.
//
// The site lists jobs per job function: frmJobCategories.aspx links one
// frmfuncwisejob.aspx listing per function (GET = page 1, 10 rows), and later
// pages are a __VIEWSTATE postback of the pager dropdown to the same URL. No
// cookies are needed.
//
// Of the ~30,000 postings, ~28,000 are freelancer / field-sales roles in four
// functions, so the module never walks the whole site: it takes an allow-list
// of function names, `jio: { functions: ["Engineering & Technology", ...] }`
// (names as shown on the categories page, case-insensitive), and defaults to
// the corporate functions in DEFAULT_FUNCTIONS. `max_pages` is the page
// ceiling PER FUNCTION.
//
// The list carries no description; that is left for the JD fetcher.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';

const BASE_URL = 'https://careers.jio.com/';
const CATEGORIES_URL = `${BASE_URL}frmJobCategories.aspx`;
const PAGER_FIELD = 'ctl00$MainContent$lstJoblist$DataPager1$ctl00$PageDropDownList';
const PAGE_SIZE_FIELD = 'ctl00$MainContent$ddlentries';
const DEFAULT_MAX_PAGES = 50; // per function: 500 jobs
const MAX_PAGES_CAP = 500;
const INTER_PAGE_DELAY_MS = 200;
// The Python caller kills the bridge at 300 s and would lose everything; stop
// with what we have well before that.
const TIME_BUDGET_MS = 240_000;

// Corporate functions. Deliberately NOT here: Freelancer, Freelancer - Sales
// Associate, Jio Sales Associate, Business Operations (the ~28,000 bulk), nor
// Sales and Distribution, Customer Service, Operations, Supply Chain, Others,
// Freelancer Enterprise, Apprentice (field / store / warehouse roles).
export const DEFAULT_FUNCTIONS = [
  'Engineering & Technology',
  'Infrastructure',
  'IT & Systems',
  'Product Management',
  'Information Security',
  'Finance Compliance & Accounting',
  'Human Resources & Training',
  'Legal',
  'Marketing',
  'Corporate Affairs',
  'Regulatory',
  'Procurement and Contracts',
  'Corporate Services (Admin)',
];

function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

function resolveFunctions(entry) {
  const v = entry?.jio?.functions;
  const names = Array.isArray(v) ? v.filter(s => typeof s === 'string' && s.trim()) : [];
  return names.length ? names : DEFAULT_FUNCTIONS;
}

const clean = s => decodeEntities(String(s ?? '')).replace(/\s+/g, ' ').trim();
const key = s => clean(s).toLowerCase();

// '01 Oct 2026' → epoch ms (UTC, so the result does not depend on the host TZ).
function toEpochMs(value) {
  if (!/^\d{1,2} [A-Za-z]{3} \d{4}$/.test(value)) return undefined;
  const parsed = Date.parse(`${value} UTC`);
  return Number.isNaN(parsed) ? undefined : parsed;
}

// The site's hrefs are relative with encrypted base64 params (raw + and /);
// they are reused verbatim. Anything that is not the expected page on this
// host is dropped, so a scraped href can never point the request elsewhere.
function siteUrl(href, page) {
  const h = decodeEntities(String(href ?? '')).trim();
  return h.toLowerCase().startsWith(`${page}?`) && !/[\s"'<>#]/.test(h) ? BASE_URL + h : null;
}

const spanText = (html, id) => html.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))?.[1] ?? '';

/**
 * The job-function links on frmJobCategories.aspx. Exported for tests.
 * @param {string} html
 * @returns {{ name: string, url: string }[]}
 */
export function parseJioFunctions(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/id="MainContent_rptJoblist_HRFLink_(\d+)"\s+href="([^"]*)"/g)) {
    const name = clean(spanText(html, `MainContent_rptJoblist_lblfunctional_${m[1]}`));
    const url = siteUrl(m[2], 'frmfuncwisejob.aspx');
    if (name && url) out.push({ name, url });
  }
  return out;
}

/**
 * Normalize one listing page. Exported for tests.
 * `fields` are the hidden inputs the next pager postback must send back.
 * @param {string} html
 * @param {string} company
 * @returns {{ jobs: import('./_types.js').Job[], pages: number, fields: Record<string, string> }}
 */
export function parseJioPage(html, company) {
  if (!html || !String(html).trim()) return { jobs: [], pages: 1, fields: {} };
  html = String(html);
  if (!html.includes('name="__VIEWSTATE"')) {
    throw new Error('jio: listing page has no __VIEWSTATE form field — page layout changed or a block page was served');
  }

  /** @type {Record<string, string>} */
  const fields = {};
  for (const [tag] of html.matchAll(/<input\b[^>]*\btype="hidden"[^>]*>/gi)) {
    const name = tag.match(/\bname="([^"]*)"/)?.[1];
    if (name) fields[decodeEntities(name)] = decodeEntities(tag.match(/\bvalue="([^"]*)"/)?.[1] ?? '');
  }

  const jobs = [];
  for (const m of html.matchAll(/id="MainContent_lstJoblist_hylUser_(\d+)"\s+href="([^"]*)"[^>]*>([^<]*)</g)) {
    // "Network Engineer ( 87176331 )" — the trailing requisition number is not part of the title.
    const title = clean(m[3]).replace(/\s*\(\s*\d+\s*\)$/, '');
    const url = siteUrl(m[2], 'frmjobdescription.aspx');
    if (!title || !url) continue;
    jobs.push({
      title,
      url,
      company,
      location: clean(spanText(html, `MainContent_lstJoblist_Label2_${m[1]}`)),
      postedAt: toEpochMs(clean(spanText(html, `MainContent_lstJoblist_Label1_${m[1]}`))),
    });
  }

  const pages = Number(html.match(/Showing\s+\d+\s+of\s+(\d+)\s+Pages/i)?.[1]) || 1;
  return { jobs, pages, fields };
}

function postBody(fields, page) {
  return new URLSearchParams({
    ...fields,
    __EVENTTARGET: PAGER_FIELD,
    __EVENTARGUMENT: '',
    [PAGER_FIELD]: String(page),
    [PAGE_SIZE_FIELD]: '10',
  }).toString();
}

/** @type {Provider} */
export default {
  id: 'jio',

  detect(entry) {
    return entry?.provider === 'jio' ? { url: CATEGORIES_URL } : null;
  },

  async fetch(entry, ctx) {
    const company = entry.name || 'Jio';
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const deadline = Date.now() + TIME_BUDGET_MS;

    const functions = parseJioFunctions(await fetchTextWithRetry(ctx, CATEGORIES_URL, { redirect: 'error' }));
    if (!functions.length) throw new Error('jio: no job-function links found on frmJobCategories.aspx — page layout changed');
    const byName = new Map(functions.map(f => [key(f.name), f]));

    const jobs = [];
    const seen = new Set();
    let pagesOk = 0;
    let lastErr;

    for (const wanted of resolveFunctions(entry)) {
      const fn = byName.get(key(wanted));
      // A function with no openings is simply absent from the categories page.
      if (!fn) { console.warn(`⚠️ jio: function "${wanted}" is not listed on the site right now — skipped`); continue; }

      let fields = {};
      for (let page = 1; page <= maxPages; page++) {
        if (Date.now() > deadline) {
          console.warn(`⚠️ jio: time budget reached in "${fn.name}" page ${page} — returning ${jobs.length} jobs; narrow jio.functions`);
          return jobs;
        }
        await sleep(INTER_PAGE_DELAY_MS, ctx);

        let parsed;
        try {
          const html = await fetchTextWithRetry(ctx, fn.url, page === 1
            ? { redirect: 'error' }
            : {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: postBody(fields, page),
              redirect: 'error',
            });
          parsed = parseJioPage(html, company);
        } catch (err) {
          // A probe must see the original rejection; a real scan keeps what it has.
          if (probing) throw err;
          lastErr = err;
          console.warn(`⚠️ jio: "${fn.name}" page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
          break;
        }
        pagesOk++;

        let added = 0;
        for (const job of parsed.jobs) {
          if (seen.has(job.url)) continue;
          seen.add(job.url);
          jobs.push(job);
          added++;
        }
        fields = parsed.fields;

        // `added === 0` also stops a pager that ignored the postback and served page 1 again.
        if (page >= parsed.pages || added === 0) break;
        if (page === maxPages && !probing) {
          console.warn(`⚠️ jio: "${fn.name}" stopped at ${maxPages} of ${parsed.pages} pages — raise max_pages on this entry for the full function`);
        }
      }
      if (probing) break; // one function is enough for a liveness probe
    }

    // Every listing failed: an error, not an honest empty board.
    if (!pagesOk && lastErr) throw lastErr;
    return jobs;
  },
};
