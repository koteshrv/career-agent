// Google Careers (www.google.com/about/careers/applications/jobs/results/<id>[-slug]): the
// page embeds its job as AF_initDataCallback ds:0, fetched by the batchexecute RPC
// `sf9Qmf` with request ["<id>"] (AF_dataServiceRequests in the page). We call that RPC
// directly: ~5 KB of JSON instead of the 1.1 MB page. The row is the same array the
// r06xKb search RPC lists, so providers/google.mjs builds its inline JD with googleJobToText().
// An unknown id answers row[2] = null with gRPC status 5 (NOT_FOUND).
import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['www.google.com'];
const RE = /^https:\/\/www\.google\.com\/about\/careers\/applications\/(?:[a-z-]+\/)?jobs\/results\/(\d+)/i;
const RPC = 'https://www.google.com/about/careers/applications/_/HiringCportalFrontendUi/data/batchexecute?rpcids=sf9Qmf';

const html = v => htmlToTextFull(Array.isArray(v) ? v[1] : v);

/** @param {any[]} job - one job row of either RPC @returns {string} JD text without the title */
export function googleJobToText(job) {
  if (!Array.isArray(job)) return '';
  const resp = html(job[3]);
  return joinParts([html(job[10]), resp && `Responsibilities\n${resp}`, html(job[4]), html(job[15])]);
}

/** Pure: batchexecute body -> {text, final} | {text:'', closed} | null. Exported for tests. */
export function parseGoogleRpc(body, id) {
  const rows = JSON.parse(String(body).replace(/^\)\]\}'\s*/, ''));
  const row = rows.find(r => Array.isArray(r) && r[0] === 'wrb.fr' && r[1] === 'sf9Qmf');
  if (!row) return null;
  if (row[2] == null) {
    if (Array.isArray(row[5]) && row[5][0] === 5) return { text: '', closed: true };
    return null;
  }
  const job = JSON.parse(row[2])?.[0];
  if (!Array.isArray(job) || String(job[0]) !== String(id)) return { text: '', closed: true };
  const body2 = googleJobToText(job);
  return { text: body2 ? joinParts([job[1], body2]) : '', final: true };  // the page's own ds:0 record
}

export default {
  id: 'google',
  hosts,
  matches: job => RE.test(job.url || ''),
  async fetch(job, ctx) {
    const id = RE.exec(job.url)[1];
    const fReq = JSON.stringify([[['sf9Qmf', JSON.stringify([id]), null, 'generic']]]);
    const body = await fetchTextWithRetry(ctx, RPC, {
      method: 'POST',
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: '*/*', 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `f.req=${encodeURIComponent(fReq)}`,
      redirect: 'error', timeoutMs: 15_000,
    }, { retries: 1 });
    return parseGoogleRpc(body, id);
  },
};
