// MyNextHire: posting URL is `https://<tenant>.mynexthire.com/employer/jobs?p=<base64>`
// or `?src=careers&p=<base64>` or `?src%3Dcareers%26p%3D<base64>`.
// The base64 context contains `reqId`.
// The requisition list API (`/employer/careers/reqlist/get`) returns active jobs with full `jdDisplay`.
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['mynexthire.com'];

const CACHE_TTL_MS = 60_000;
/** @type {Map<string, { time: number, list: any[] }>} */
const tenantCache = new Map();

/** @returns {{tenant:string, reqId:number}|null} */
export function parseJobUrl(url) {
  try {
    const u = new URL(url);
    const m = /^([a-z0-9][a-z0-9-]{0,62})\.mynexthire\.com$/i.exec(u.hostname);
    if (!m || m[1].toLowerCase() === 'www') return null;
    const tenant = m[1].toLowerCase();

    let p = u.searchParams.get('p');
    if (!p) {
      const raw = u.search.slice(1);
      const match = /(?:^|[&?]|%26)p(?:=|%3D)([^&%]+)/i.exec(raw);
      if (match) p = decodeURIComponent(match[1]);
    }
    if (!p) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(p, 'base64').toString('utf8'));
    } catch {
      return null;
    }
    const reqId = Number.isSafeInteger(payload?.reqId) ? payload.reqId : null;
    return reqId ? { tenant, reqId } : null;
  } catch {
    return null;
  }
}

function formatLocation(row) {
  if (typeof row?.location === 'string' && row.location.trim()) return row.location.trim();
  if (Array.isArray(row?.locationList)) {
    return row.locationList.map(l => (typeof l?.office === 'string' ? l.office.trim() : '')).filter(Boolean).join(' | ');
  }
  return '';
}

/** Pure: one list row -> JD text. */
export const rowText = row => joinParts([
  row?.reqTitle,
  [formatLocation(row), row?.experience, row?.jobType].filter(Boolean).join(' | '),
  htmlToTextFull(row?.jdDisplay),
]);

export default {
  id: 'mynexthire',
  hosts,
  matches: job => parseJobUrl(job?.url) !== null,
  async fetch(job, ctx) {
    const parsed = parseJobUrl(job?.url);
    if (!parsed) return null;
    const { tenant, reqId } = parsed;

    const now = Date.now();
    const cached = tenantCache.get(tenant);
    let rows = null;
    if (cached && now - cached.time < CACHE_TTL_MS) {
      rows = cached.list;
    } else {
      const apiUrl = `https://${tenant}.mynexthire.com/employer/careers/reqlist/get`;
      const body = JSON.stringify({ source: 'careers', code: '', filterByBuId: -1 });
      const headers = {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': BROWSER_LIKE_USER_AGENT,
      };

      try {
        const json = await fetchJsonWithRetry(ctx, apiUrl, {
          method: 'POST',
          headers,
          body,
          redirect: 'error',
          timeoutMs: 15_000,
        }, { retries: 1 });

        rows = Array.isArray(json?.reqDetailsBOList) ? json.reqDetailsBOList : [];
        tenantCache.set(tenant, { time: now, list: rows });
      } catch (err) {
        if (err?.status === 402 || err?.status === 404 || err?.status === 410) {
          return { text: '', closed: true, final: true };
        }
        throw err;
      }
    }

    const hit = rows.find(r => r?.reqId === reqId);
    if (hit) {
      const text = rowText(hit);
      return { text, closed: false, final: true };
    }

    return { text: '', closed: true, final: true };
  },
};

