// Workday: the career site's own public CXS JSON, GET https://{host}/wday/cxs/{tenant}/{site}/job/{path}
// for a posting URL https://{tenant}.wd{N}.myworkdayjobs.com[/{locale}]/{site}/job/{location}/{title}_{reqId}.
// A URL without the {site} segment (https://host[/locale]/job/...) takes the site from the tenant's
// providers.json entry. 404/410 = posting gone. Non-JSON answers throw, so the fallback chain continues.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';
import { providerEntries } from './_platform.mjs';

export const hosts = ['myworkdayjobs.com'];

const HOST_RE = /^([a-z0-9-]+)\.(wd[a-z0-9-]*)\.myworkdayjobs\.com$/i;
const LOCALE_RE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;

const siteFromProviders = tenant => {
  for (const e of providerEntries('workday')) {
    for (const u of [e.api, e.careers_url, e.url]) {
      const m = /^https:\/\/([\w-]+)\.wd[\w-]*\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)/.exec(u || '');
      if (m && m[1].toLowerCase() === tenant && m[2] !== 'job') return m[2];
    }
  }
  return null;
};

/** @returns {{api:string, tenant:string, site:string}|null} */
export function parseWorkdayUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const hm = HOST_RE.exec(u.hostname);
  if (!hm) return null;
  const tenant = hm[1].toLowerCase();
  const seg = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (seg[0] && LOCALE_RE.test(seg[0]) && seg[0] !== 'job') seg.shift();
  const at = seg.indexOf('job');
  if (at < 0 || at === seg.length - 1) return null;
  const site = at === 0 ? siteFromProviders(tenant) : seg[0];
  if (!site || at > 1) return null;
  let rest = seg.slice(at + 1);
  if (rest.at(-1) === 'apply' || rest.at(-1) === 'applyManually') rest = rest.slice(0, -1);
  if (!rest.length) return null;
  return { tenant, site, api: `https://${u.hostname}/wday/cxs/${tenant}/${site}/job/${rest.map(encodeURIComponent).join('/')}` };
}

/** CXS payload -> {text, closed, final, locations, ...} | null. */
export function parseWorkdayJob(j) {
  const p = j?.jobPostingInfo;
  if (!p || typeof p !== 'object') return null;
  const locations = [...new Set([p.location, ...(Array.isArray(p.additionalLocations) ? p.additionalLocations : [])]
    .map(s => (typeof s === 'string' ? s.trim() : '')).filter(Boolean))];
  const country = p.country?.descriptor || p.jobRequisitionLocation?.country?.descriptor || '';
  const meta = [
    locations.length && `Location: ${locations.join('; ')}`,
    country && `Country: ${country}`,
    p.timeType && `Time type: ${p.timeType}`,
    p.jobReqId && `Job requisition ID: ${p.jobReqId}`,
    (p.startDate || p.postedOn) && `Posted: ${p.startDate || p.postedOn}`,
  ].filter(Boolean).join('\n');
  const body = htmlToTextFull(p.jobDescription);
  if (!body) return null;
  return {
    text: joinParts([p.title, meta, body]),
    closed: p.posted === false,  // a live posting reports posted:true; gone ones usually 404 instead
    final: true,
    locations, country, canApply: p.canApply, timeType: p.timeType, jobReqId: p.jobReqId, startDate: p.startDate,
  };
}

export default {
  id: 'workday',
  hosts,
  matches: job => !!parseWorkdayUrl(job.url),
  async fetch(job, ctx) {
    const t = parseWorkdayUrl(job.url);
    if (!t) return null;
    let json;
    try {
      json = await fetchJsonWithRetry(ctx, t.api, { headers: { accept: 'application/json' }, timeoutMs: 15_000 }, { retries: 1 });
    } catch (err) {
      if (err?.status === 404 || err?.status === 410) return { text: '', closed: true, final: true };
      throw err;
    }
    return parseWorkdayJob(json);
  },
};
