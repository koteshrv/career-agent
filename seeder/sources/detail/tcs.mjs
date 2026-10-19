// TCS iBegin: config/jd_rules/tcs.json holds the URL shape, endpoints, token names and
// the text. Plugin for the handshake (the site's /csrf answers 401 but sets the session
// cookie + XSRF token the API requires) and the apply-by date.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { compiledRule, fill, pluginDetailer } from './_rules.mjs';

const c = compiledRule('tcs');
const P = c.params;

/** @returns {{locale:string, id:string, kind:'J'|'W'}|null} */
export function parseTcsUrl(url) {
  const v = c.match({ url });
  return v && { locale: v.locale, id: v.id, kind: v.kind };
}

/** Pure: payload -> {text, closed}. `now` is injectable. */
export function parseTcsPayload(resp, id, now = Date.now()) {
  const r = c.parse(resp, { vars: { id } });
  if (!r || r.closed) return r || { text: '', closed: true };
  const t = Date.parse(String(resp.payload[P.expiry_field] || '').replace(' ', 'T') + 'Z');
  return { ...r, closed: Number.isFinite(t) && t + P.expiry_grace_days * 86_400_000 < now };  // keeps the rule's final
}

export const { hosts } = c;
export default pluginDetailer('tcs', {
  parse: (body, { vars }) => parseTcsPayload(body, vars.id),
  async fetch(job, ctx, vars) {
    const api = fill(P.api_base, vars);
    const raw = ctx.rawFetch || fetch; // csrf answers 401, which ctx.fetch* would throw away with its headers
    const init = await raw(api + P.csrf_path, { headers: { 'User-Agent': P.user_agent }, redirect: 'error', signal: AbortSignal.timeout(P.csrf_timeout_ms) });
    const cookies = (typeof init.headers.getSetCookie === 'function' ? init.headers.getSetCookie() : []).map(x => x.split(';')[0]);
    const token = init.headers.get(P.token_header) || cookies.find(x => x.startsWith(`${P.token_cookie}=`))?.slice(P.token_cookie.length + 1);
    if (!token) throw Object.assign(new Error('tcs: no XSRF token from /csrf'), { status: init.status });
    const url = api + fill(vars.kind === P.walkin_kind ? P.walkin_desc_path : P.desc_path, vars);
    const resp = await fetchJsonWithRetry(ctx, url, {
      headers: {
        accept: 'application/json, text/plain, */*', 'user-agent': P.user_agent, [P.request_token_header]: token,
        cookie: cookies.join('; '), referer: job.url,
      },
      redirect: 'error', timeoutMs: P.timeout_ms,
    }, { retries: 1 });
    return parseTcsPayload(resp, vars.id);
  },
});
