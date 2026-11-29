// Darwinbox: config/jd_rules/darwinbox.json holds the URL shape, endpoints, page size
// and the item text. Plugin for the flow: prime the Cloudflare cookie with a GET of the
// careers page, then POST the public alljobs list with an id filter, paging only if a
// tenant ignores the filter. Over Node's HTTP client Cloudflare 403s these tenants;
// fetch-detail.mjs retries that 403 over a browser-transport ctx, which owns its cookies.
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, fetchResponseWithRetry } from '../providers/_http.mjs';
import { cookieHeaderFrom } from '../providers/csod.mjs';
import { compiledRule, fill, pluginDetailer } from './_rules.mjs';

const c = compiledRule('darwinbox');
const P = c.params;

/** @returns {{origin:string, companyId:string, id:string}|null} */
export function parseJobUrl(url) {
  const v = c.match({ url });
  return v && { origin: v.origin, companyId: v.companyId, id: v.id };
}

/** Pure: one alljobs item -> text (title, a facts line, the JD). */
export const darwinboxItemText = item => c.text(item);

export const { hosts } = c;
export default pluginDetailer('darwinbox', {
  parse: (body, { vars }) => {
    const hit = Array.isArray(body?.data) ? body.data.find(r => r?.id === vars.id) : null;
    return hit ? { text: darwinboxItemText(hit), closed: false, final: true } : null;
  },
  async fetch(job, ctx, vars) {
    const pageUrl = fill(P.page_url, vars);
    const apiUrl = fill(P.api_url, vars);
    let cookie = '';
    if (ctx.transport !== 'browser' && typeof ctx.fetchResponse === 'function') {
      const res = await fetchResponseWithRetry(ctx, pageUrl, {
        redirect: 'error', headers: { accept: 'text/html', 'user-agent': BROWSER_LIKE_USER_AGENT }, timeoutMs: P.page_timeout_ms,
      }, { retries: 1 });
      cookie = cookieHeaderFrom(typeof res?.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : []);
    }
    const headers = {
      'content-type': 'application/json', accept: 'application/json, text/plain, */*',
      origin: vars.origin, referer: pageUrl, 'user-agent': BROWSER_LIKE_USER_AGENT, ...(cookie ? { cookie } : {}),
    };
    let seen = 0;
    for (let page = 1; page <= P.max_pages; page++) {
      const json = await fetchJsonWithRetry(ctx, apiUrl, {
        method: 'POST', headers, redirect: 'error', timeoutMs: P.timeout_ms,
        body: JSON.stringify({ companyId: vars.companyId, page, sort_option: P.sort_option, limit: P.limit, id: vars.id }),
      }, { retries: 1 });
      const rows = Array.isArray(json?.data) ? json.data : null;
      if (!rows) return null;
      const hit = rows.find(r => r?.id === vars.id);
      if (hit) {
        return { text: darwinboxItemText(hit), closed: false, final: true };  // the record the page renders, even when it has no jd
      }
      seen += rows.length;
      const total = Number.isFinite(json[P.total_field]) ? json[P.total_field] : 0;
      // Full listing seen without this id: the posting is no longer published.
      if (rows.length === 0 || seen >= total) return { text: '', closed: true };
    }
    return null;
  },
});
