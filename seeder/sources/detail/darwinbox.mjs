// Darwinbox job pages are an Angular SPA; the JD is not in the HTML. The board's
// own public list endpoint (POST /ms/candidateapi/job/alljobs, the one
// providers/darwinbox.mjs pages through) carries the full `jd` HTML per posting
// and honours an `id` filter, so one request returns exactly this job. The
// single-job GET (/ms/candidateapi/job/<id>) is behind a Cloudflare block page
// for non-browser clients, so it is not used.
//
// Cloudflare also 403s Node's HTTP/1.1 client on these tenants (see the note in
// providers/darwinbox.mjs): over ctx.transport === 'http' that surfaces as a
// thrown error with .status 403 and the caller records the job as blocked. It
// works unchanged when the caller supplies a browser-transport ctx.
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, fetchResponseWithRetry } from '../providers/_http.mjs';
import { cookieHeaderFrom } from '../providers/csod.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['darwinbox.in', 'darwinbox.com'];
const LIMIT = 200;
const MAX_PAGES = 10; // only used if a tenant ignores the id filter

/** @returns {{origin:string, companyId:string, id:string}|null} */
export function parseJobUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || !/\.darwinbox\.(in|com)$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/ms\/candidate(?:v2)?\/([^/]+)\/careers\/jobDetails\/([^/?#]+)/);
  return m ? { origin: u.origin, companyId: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]) } : null;
}

/** Pure: one alljobs item -> text (title, a facts line, the JD). Exported for tests. */
export function darwinboxItemText(item) {
  const clean = v => String(v || '').replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
  const loc = clean(item.locations || item.officelocation_show_arr);
  const facts = [
    item.department_name_only || item.department_name,
    item.emp_type_name,
    item.experience && `Experience: ${item.experience}`,
    loc && `Location: ${loc}`,
  ].filter(Boolean).join(' | ');
  const jd = htmlToTextFull(item.jd) || htmlToTextFull(item.jd_summary);
  // A tenant that published no JD yields just the title, which the caller's quality gate rejects.
  return joinParts([item.title || item.designation_name, jd && facts, jd]);
}

export default {
  id: 'darwinbox',
  hosts,
  matches: job => !!parseJobUrl(job.url),
  async fetch(job, ctx) {
    const t = parseJobUrl(job.url);
    if (!t) return null;
    const pageUrl = `${t.origin}/ms/candidatev2/${t.companyId}/careers/allJobs`;
    const apiUrl = `${t.origin}/ms/candidateapi/job/alljobs?companyId=${encodeURIComponent(t.companyId)}`;
    // Same handshake as the provider: the API answers a plain client only with the
    // cookie a prior GET of the careers page set. A browser ctx owns its cookies.
    let cookie = '';
    if (ctx.transport !== 'browser' && typeof ctx.fetchResponse === 'function') {
      const res = await fetchResponseWithRetry(ctx, pageUrl, {
        redirect: 'error', headers: { accept: 'text/html', 'user-agent': BROWSER_LIKE_USER_AGENT }, timeoutMs: 12_000,
      }, { retries: 1 });
      cookie = cookieHeaderFrom(typeof res?.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : []);
    }
    const headers = {
      'content-type': 'application/json', accept: 'application/json, text/plain, */*',
      origin: t.origin, referer: pageUrl, 'user-agent': BROWSER_LIKE_USER_AGENT, ...(cookie ? { cookie } : {}),
    };
    let seen = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const json = await fetchJsonWithRetry(ctx, apiUrl, {
        method: 'POST', headers, redirect: 'error', timeoutMs: 15_000,
        body: JSON.stringify({ companyId: t.companyId, page, sort_option: 'new', limit: LIMIT, id: t.id }),
      }, { retries: 1 });
      const rows = Array.isArray(json?.data) ? json.data : null;
      if (!rows) return null;
      const hit = rows.find(r => r?.id === t.id);
      if (hit) {
        const text = darwinboxItemText(hit);
        return text ? { text, closed: false } : null;
      }
      seen += rows.length;
      const total = Number.isFinite(json.job_counts) ? json.job_counts : 0;
      // Full listing seen without this id: the posting is no longer published.
      if (rows.length === 0 || seen >= total) return { text: '', closed: true };
    }
    return null;
  },
};
