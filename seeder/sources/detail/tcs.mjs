// TCS iBegin (ibegin.tcsapps.com/candidate/next/...) is an Angular shell. Its job
// page route calls GET /candidate/next/api/<locale>/job/desc/<id without the J>
// (suffix W = walk-in: .../job/desc/walkin/<id>). Like the TCS provider, we first
// hit the site's own /csrf endpoint (it answers 401 but sets the session cookie +
// X-NEXT-XSRF-TOKEN the API then requires).
// The API does NOT 404 an unknown/overflowing id: it can answer with a different
// job, so the returned jobId is checked against the requested one.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['tcsapps.com'];
const BASE = 'https://ibegin.tcsapps.com/candidate/next/api';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** @returns {{locale:string, id:string, kind:'J'|'W'}|null} */
export function parseTcsUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)tcsapps\.com$/.test(u.hostname)) return null;
    const m = u.pathname.match(/\/candidate\/next\/([a-z]{2}-[A-Z]{2})\/jobs\/(\d+)([JW])\/?$/);
    return m ? { locale: m[1], id: m[2], kind: m[3] } : null;
  } catch { return null; }
}

/** Pure: payload -> {text, closed}. Exported for tests. `now` is injectable. */
export function parseTcsPayload(resp, id, now = Date.now()) {
  const p = resp?.payload;
  if (!p || String(p.jobId) !== String(id)) return { text: '', closed: true }; // not found
  const desc = htmlToTextFull(p.description);
  const facts = [p.location && `Location: ${p.location}`, p.experience && `Experience: ${p.experience}`,
    p.role && `Role: ${p.role}`, p.skilldetail && `Skills: ${p.skilldetail}`, p.qualifications && `Qualification: ${p.qualifications}`]
    .filter(Boolean).join(' | ');
  const t = Date.parse(String(p.applyby || '').replace(' ', 'T') + 'Z');
  const closed = Number.isFinite(t) && t + 86_400_000 < now;
  // No description published: return just the title, which the caller's quality gate rejects.
  return { text: joinParts([p.title, desc && facts, desc]), closed };
}

export default {
  id: 'tcs',
  hosts,
  matches: job => !!parseTcsUrl(job.url),
  async fetch(job, ctx) {
    const t = parseTcsUrl(job.url);
    if (!t) return null;
    const api = `${BASE}/${t.locale}`;
    const raw = ctx.rawFetch || fetch; // csrf answers 401, which ctx.fetch* would throw away with its headers
    const init = await raw(`${api}/csrf`, { headers: { 'User-Agent': UA }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    const cookies = (typeof init.headers.getSetCookie === 'function' ? init.headers.getSetCookie() : []).map(c => c.split(';')[0]);
    const token = init.headers.get('X-NEXT-XSRF-TOKEN') || cookies.find(c => c.startsWith('XSRF-TOKEN='))?.slice(11);
    if (!token) throw Object.assign(new Error('tcs: no XSRF token from /csrf'), { status: init.status });
    const url = `${api}/job/desc/${t.kind === 'W' ? 'walkin/' : ''}${t.id}`;
    const resp = await fetchJsonWithRetry(ctx, url, {
      headers: {
        accept: 'application/json, text/plain, */*', 'user-agent': UA, 'next-xsrf-token': token,
        cookie: cookies.join('; '), referer: job.url,
      },
      redirect: 'error', timeoutMs: 15_000,
    }, { retries: 1 });
    return parseTcsPayload(resp, t.id);
  },
};
