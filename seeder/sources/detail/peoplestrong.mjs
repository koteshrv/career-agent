// PeopleStrong candidate portals (<tenant>.peoplestrong.com) are an Angular shell:
// plain HTML has no JD, so every posting used to cost a Playwright render. The
// page itself GETs /api/cp/rest/altone/cp/job/<code>/v2 on the tenant's own host
// and renders the JSON; we call that same public endpoint (no session needed).
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { resolveOrigin } from '../providers/peoplestrong.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['peoplestrong.com'];

// Same `part` list the page sends, typo ("descriprion") included.
const PARTS = 'basic,organisational,descriprion,workflow,skill,qualification,certification,language,applied';

const parse = url => {
  const origin = resolveOrigin({ careers_url: url });
  if (!origin) return null;
  const m = /^\/job\/detail\/([^/?#]+)\/?$/.exec(new URL(url).pathname);
  if (!m) return null;
  // Codes like "LNT/SE-E/1893593": the portal links and the API both use "LNT_SE-E_1893593";
  // providers/peoplestrong.mjs stores them percent-encoded (LNT%2FSE-E%2F1893593).
  let code;
  try { code = decodeURIComponent(m[1]).replaceAll('/', '_'); } catch { return null; }
  return { origin, code: encodeURIComponent(code) };
};

/** Pure: API JSON -> {text, closed} | null. Exported for tests. */
export function parsePeopleStrongJob(j) {
  const r = j && j.response;
  if (!r || typeof r !== 'object') return null;
  // An unknown code still answers 200, with only salary/name stubs: the portal has no such job.
  if (!r.requisitionCode && !r.jobTitle) return { text: '', closed: true };
  if (r.requisitionStatus && String(r.requisitionStatus).toUpperCase() !== 'OPEN') return { text: '', closed: true };
  const body = htmlToTextFull(r.jobDescription);
  return body ? { text: joinParts([r.jobTitle, body]) } : null;  // no JD: let the page tiers try
}

export default {
  id: 'peoplestrong',
  hosts,
  matches: job => !!parse(job.url),
  async fetch(job, ctx) {
    const { origin, code } = parse(job.url);
    const json = await fetchJsonWithRetry(ctx, `${origin}/api/cp/rest/altone/cp/job/${code}/v2?part=${PARTS}&isReqId=false`, {
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'application/json, text/plain, */*', referer: job.url },
      redirect: 'error',
      timeoutMs: 15_000,
    }, { retries: 1 });
    return parsePeopleStrongJob(json);
  },
};
