// Zwayam career sites are an Angular shell: the HTML has no JD. The page itself
// POSTs {jobUrl, externalSource, campusUrl} to public.zwayam.com's jobs-service
// and renders the JSON. We call that same public endpoint. (companyId is optional;
// the job slug is globally unique.)
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

const API = 'https://public.zwayam.com/jobs-service/v1/jobs/careersite';
export const hosts = [
  'persistent.com', 'coforge.com', 'cyient.com', 'happiestminds.com', 'itcinfotech.com',
  'cult.fit', 'practo.com', 'infoedge.com', 'livspace.com',
];

const slugOf = url => {
  try {
    const m = new URL(url).pathname.match(/\/jobview\/([^/]+)\/?$/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch { return null; }
};

/** Pure: API JSON -> {text, closed}. Exported for tests. */
export function parseZwayamJob(j) {
  if (!j || typeof j !== 'object') return null;
  const body = j.longDescription || j.jobConfigurationData?.Description
    || j.mediumDescription || j.shortDescription || '';
  const text = joinParts([j.jobTitle, htmlToTextFull(body)]);
  // No body at all: return nothing rather than a bare title.
  if (!htmlToTextFull(body)) return null;
  return { text, closed: j.status != null && j.status !== 1 };
}

export default {
  id: 'zwayam',
  hosts,
  matches: job => job.ats_provider === 'zwayam' && !!slugOf(job.url),
  async fetch(job, ctx) {
    const slug = slugOf(job.url);
    if (!slug) return null;
    let origin;
    try { origin = new URL(job.url).origin; } catch { return null; }
    try {
      const json = await fetchJsonWithRetry(ctx, API, {
        method: 'POST',
        headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, 'content-type': 'application/json', accept: 'application/json', origin, referer: `${origin}/` },
        body: JSON.stringify({ jobUrl: slug, externalSource: 'CAREERSITE', campusUrl: 'empty' }),
        redirect: 'error',
        timeoutMs: 15_000,
      }, { retries: 1 });
      return parseZwayamJob(json);
    } catch (err) {
      // "This job is no longer accepting applications." comes back as 404.
      if (err?.status === 404 || err?.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
