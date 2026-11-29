// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Darwinbox provider — the public "candidatev2" careers board every Darwinbox
// tenant serves at https://<tenant>.darwinbox.in (POST JSON, paginated, no
// login). One module for all tenants; target list: tracked_companies.
//
// Entry keys:
//   careers_url  https://<tenant>.darwinbox.in/ms/candidatev2/<companyId>/careers/allJobs
//                (the legacy /ms/candidate/<companyId>/careers link works too).
//                The host picks the tenant; the path segment picks the company
//                inside it — `main` when the link carries none. A group tenant
//                returns 0 jobs for `main`, so keep the id the site links to.
//   darwinbox: { companyId }   overrides the id read from careers_url.
//   transport: "browser"       for tenants whose Cloudflare refuses plain HTTP.
//
// Transport: the API sits behind Cloudflare and answers a plain client only
// when the request carries the cookie a prior GET of the careers page set. So
// on HTTP the module loads that page once and replays its cookie on the same
// origin; on the browser transport the page owns the cookies and nothing is
// primed.
// Observed 2026-10 (sonataone): the cookie is necessary but not sufficient.
// Cloudflare also 403s an HTTP/1.1 request whose header names are lowercase,
// which is all Node's fetch can send — curl with the same cookie passes over
// HTTP/2 or with Title-Case names. Until the HTTP transport speaks HTTP/2,
// every tenant needs `transport: "browser"`.

import { fetchJsonWithRetry, fetchResponseWithRetry, sleep, BROWSER_LIKE_USER_AGENT } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { cookieHeaderFrom } from './csod.mjs';
import { report } from './_slicing.mjs';

const HOST_RE = /^[a-z0-9-]+\.darwinbox\.(?:in|com)$/;
const COMPANY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PAGE_SIZE = 50; // the site asks for 10; 50 is accepted
const DEFAULT_MAX_PAGES = 40;
const MAX_PAGES_CAP = 200;
const INTER_PAGE_DELAY_MS = 250;
const MAX_LOCATIONS = 5; // store-level postings list dozens of outlets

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

/**
 * Tenant origin + companyId from an entry, or null when it is not a Darwinbox
 * careers URL. Never throws.
 * @param {any} entry
 * @returns {{ origin: string, companyId: string } | null}
 */
export function resolveTenant(entry) {
  let url;
  try {
    url = new URL(entry?.careers_url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || !HOST_RE.test(url.hostname)) return null;
  const override = entry?.darwinbox?.companyId;
  const fromPath = url.pathname.match(/^\/ms\/candidate(?:v2)?\/([^/]+)\/careers(?:\/|$)/)?.[1];
  const companyId = override ?? fromPath ?? 'main';
  if (typeof companyId !== 'string' || !COMPANY_ID_RE.test(companyId)) return null;
  return { origin: `https://${url.hostname}`, companyId };
}

const text = v => (typeof v === 'string' ? v.replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim() : '');

function formatLocation(item) {
  for (const key of ['officelocations_without_area', 'tool_tip_locations', 'officelocations_area']) {
    const list = Array.isArray(item[key]) ? [...new Set(item[key].map(text).filter(Boolean))] : [];
    if (!list.length) continue;
    const extra = list.length - MAX_LOCATIONS;
    return list.slice(0, MAX_LOCATIONS).join(' | ') + (extra > 0 ? ` (+${extra} more)` : '');
  }
  // officelocation_show_arr is the raw comma-joined form (with office codes):
  // the only location some old rows carry.
  return text(item.locations) || text(item.officelocation_show_arr) || text(item.country);
}

/**
 * Normalize one alljobs page. Exported for tests.
 * @param {any} json
 * @param {string} company
 * @param {{ origin: string, companyId: string }} tenant
 * @returns {{ jobs: import('./_types.js').Job[], total: number | null, rows: number }}
 */
export function parseDarwinboxResponse(json, company, tenant) {
  const empty = { jobs: [], total: null, rows: 0 };
  if (json == null || (typeof json === 'object' && !Object.keys(json).length)) return empty;
  if (json.data === null) return empty;
  if (!Array.isArray(json.data)) {
    throw new Error(`darwinbox: expected data[], got keys [${Object.keys(json).join(', ')}]`);
  }
  const jobs = [];
  for (const item of json.data) {
    if (!item || typeof item !== 'object') continue;
    const title = text(item.title) || text(item.designation_display_name) || text(item.designation_name);
    if (!title || typeof item.id !== 'string' || !item.id) continue;
    const seg = safeEncodeURIComponent(item.id);
    if (seg === null) continue;
    /** @type {import('./_types.js').Job} */
    const job = {
      title,
      url: `${tenant.origin}/ms/candidatev2/${tenant.companyId}/careers/jobDetails/${seg}`,
      company,
      location: formatLocation(item),
      // posted_on is the day the posting went up on the careers board (epoch s).
      postedAt: Number.isFinite(item.posted_on) && item.posted_on > 0 ? item.posted_on * 1000 : toEpochMs(item.created_on),
    };
    const description = htmlToText(item.jd);
    if (description) job.description = description;
    jobs.push(job);
  }
  return { jobs, total: Number.isFinite(json.job_counts) ? json.job_counts : null, rows: json.data.length };
}

/** @type {Provider} */
export default {
  id: 'darwinbox',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: `${tenant.origin}/ms/candidateapi/job/alljobs?companyId=${tenant.companyId}` } : null;
  },

  async fetch(entry, ctx) {
    // Allowlist guard: runs before any network call.
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`darwinbox: careers_url must be https://<tenant>.darwinbox.in/... (got ${entry?.careers_url})`);
    const company = entry.name || '';
    const apiUrl = `${tenant.origin}/ms/candidateapi/job/alljobs?companyId=${tenant.companyId}`;
    const pageUrl = `${tenant.origin}/ms/candidatev2/${tenant.companyId}/careers/allJobs`;
    const probing = Number(ctx?.maxPages) > 0;
    const maxPages = Math.min(resolveMaxPages(entry), probing ? Number(ctx.maxPages) : Infinity);
    const inBrowser = ctx?.transport === 'browser';

    // Same origin for the page and the API, and redirect:'error' on both, so
    // the replayed cookie can never reach another host.
    let cookie = '';
    if (!inBrowser && typeof ctx.fetchResponse === 'function') {
      const res = await fetchResponseWithRetry(ctx, pageUrl, {
        redirect: 'error',
        headers: { accept: 'text/html', 'user-agent': BROWSER_LIKE_USER_AGENT },
      });
      cookie = cookieHeaderFrom(typeof res?.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : []);
    }
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/plain, */*',
      origin: tenant.origin,
      referer: pageUrl,
      'user-agent': BROWSER_LIKE_USER_AGENT,
      ...(cookie ? { cookie } : {}),
    };

    const jobs = [];
    const seen = new Set();
    let rows = 0;
    let truncated = false;
    let totalReported = null;

    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);

      let json;
      try {
        json = await fetchJsonWithRetry(ctx, apiUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ companyId: tenant.companyId, page, sort_option: 'new', limit: PAGE_SIZE }),
          redirect: 'error',
        });
      } catch (err) {
        // A probe must see the original rejection; a real scan keeps what it has.
        if (probing || page === 1) {
          if (err?.status === 500 && /Invalid subdomain/i.test(err?.body ?? '')) {
            err.message = `darwinbox: tenant "${tenant.origin}" does not exist (API says "Invalid subdomain"); the careers_url subdomain is wrong or retired`;
          }
          if (!probing && !inBrowser && err?.status === 403) err.message += ' (Cloudflare refused plain HTTP: set "transport": "browser" on this entry)';
          throw err;
        }
        console.warn(`⚠️ darwinbox: page ${page} failed — ${err.message} (keeping ${jobs.length} jobs)`);
        return report(jobs, { total: totalReported, truncated: true });
      }

      const parsed = parseDarwinboxResponse(json, company, tenant);
      if (totalReported === null && typeof parsed.total === 'number') totalReported = parsed.total;
      for (const job of parsed.jobs) {
        if (seen.has(job.url)) continue;
        seen.add(job.url);
        jobs.push(job);
      }

      // Not `rows < PAGE_SIZE`: a tenant that clamps `limit` would end the walk early.
      rows += parsed.rows;
      if (parsed.rows === 0 || (parsed.total !== null && rows >= parsed.total)) break;
      if (page === maxPages && !probing) truncated = true;
    }

    if (truncated) console.warn(`⚠️ darwinbox: stopped at ${maxPages} pages — raise max_pages on this entry for the full board`);
    return report(jobs, { total: totalReported, truncated });
  },
};
