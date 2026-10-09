// TurboHire tenant pages (https://<tenant>.turbohire.co/job/publicjobs/<id>) are a
// React shell. The page gets an anonymous bearer from api.turbohire.co's
// token/noauth (Referer = the tenant site) and then GETs
// /api/publicjobs?jobId=<obfuscated id>&fieldVisibility=0. The payload also carries
// recruiter name/email and org config; only the JD fields below are read.
import { fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['turbohire.co'];
const API = 'https://api.turbohire.co/api';

/** @returns {{site:string, id:string}|null} id is the canonical (re-encoded) token. */
export function parseTurbohireUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/^[a-z0-9-]+\.turbohire\.co$/.test(u.hostname) || /^(api|www|app)\./.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/job\/publicjobs\/([^/]+)\/?$/);
    return m ? { site: u.origin, id: encodeURIComponent(decodeURIComponent(m[1])) } : null;
  } catch { return null; }
}

/** Pure: API payload -> {text, closed}. Exported for tests. */
export function parseTurbohireJob(j) {
  if (!j || typeof j !== 'object') return null;
  const body = joinParts([j.JobDescriptionV2 || j.JobDescription, j.RolesAndResponsibilitiesV2 || j.RolesAndResponsibilities,
    j.EligibilityV2 || j.Eligibility].map(htmlToTextFull));
  const skills = Array.isArray(j.Skills) && j.Skills.length ? `Skills: ${j.Skills.join(', ')}` : '';
  // JobStatus also carries hiring-stage values ("Offered", "Shortlisted") on jobs that are
  // still on the careers page, and CAREERPAGE expiry dates are unreliable, so only an
  // explicit terminal status (or the API's 404) counts as closed.
  const closed = /^(closed|inactive|archived|expired|deleted|cancell?ed)$/i.test(j.JobStatus || '');
  if (!body) return closed ? { text: '', closed } : null;
  return { text: joinParts([j.JobTitle, body, skills]), closed };
}

export default {
  id: 'turbohire',
  hosts,
  matches: job => !!parseTurbohireUrl(job.url),
  async fetch(job, ctx) {
    const t = parseTurbohireUrl(job.url);
    if (!t) return null;
    const base = { origin: t.site, referer: `${t.site}/` };
    try {
      const auth = await fetchJsonWithRetry(ctx, `${API}/token/noauth`, { headers: { accept: 'application/json', ...base }, redirect: 'error', timeoutMs: 12_000 }, { retries: 1 });
      if (!auth?.access_token) return null;
      const j = await fetchJsonWithRetry(ctx, `${API}/publicjobs?jobId=${t.id}&fieldVisibility=0`, {
        headers: { accept: 'application/json', authorization: `Bearer ${auth.access_token}`, ...base },
        redirect: 'error', timeoutMs: 20_000,
      }, { retries: 1 });
      return parseTurbohireJob(j);
    } catch (err) {
      if (err?.status === 404 || err?.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
