// Eightfold PCSX career sites (apply.careers.microsoft.com, careers.qualcomm.com, ...):
// /careers/job/<position id>. The page is an SPA that GETs
// /api/pcsx/position_details?position_id=<id>&domain=<domain>&hl=en on its own host;
// we call that same public endpoint. An unknown/removed position is 404 "Position not found".
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { onPlatform, providerEntries, providerHosts } from './_platform.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = providerHosts('eightfold', ['eightfold.ai']);
const RE = /^https:\/\/[^/?#]+\/careers\/job\/(\d+)\/?(?:[?#]|$)/;

// Branded host -> Eightfold domain, from each entry's api (`?domain=microsoft.com`).
// The API infers it from the host when omitted, so an unlisted tenant still works.
const domainByHost = new Map();
for (const e of providerEntries('eightfold')) {
  let d, hs;
  try { const a = new URL(e.api); d = a.searchParams.get('domain'); hs = [a.hostname, new URL(e.careers_url).hostname]; } catch { continue; }
  if (d) for (const h of hs) domainByHost.set(h.toLowerCase(), d);
}

/** Pure: position_details JSON -> {text, final} | {text:'', closed} | null. Exported for tests. */
export function parsePositionDetails(j) {
  const d = j && j.data;
  if (j && j.status === 404) return { text: '', closed: true };
  if (!d || !d.id) return null;
  const body = htmlToTextFull(d.jobDescription);
  return { text: body ? joinParts([d.name, body]) : '', final: true };
}

export default {
  id: 'eightfold',
  hosts,
  matches: job => onPlatform(job, 'eightfold', hosts, RE),
  async fetch(job, ctx) {
    const u = new URL(job.url);
    const q = new URLSearchParams({ position_id: RE.exec(job.url)[1] });
    const domain = domainByHost.get(u.hostname.toLowerCase());
    if (domain) q.set('domain', domain);
    q.set('hl', 'en');
    try {
      return parsePositionDetails(await fetchJsonWithRetry(ctx, `${u.origin}/api/pcsx/position_details?${q}`, {
        headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'application/json', referer: job.url },
        redirect: 'error',
        timeoutMs: 15_000,
      }, { retries: 1 }));
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
