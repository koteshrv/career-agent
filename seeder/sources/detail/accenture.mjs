// Accenture (www.accenture.com/<ll-cc>/careers/jobdetails?id=...): the server-rendered
// page carries a JSON-LD JobPosting whose `description` is the same jobDescription HTML
// the findjobs listing API returns. The page used to be rendered in Playwright, which
// timed out (~1.6k rows) or kept the site chrome in the stored JD.
// An unknown/withdrawn id answers 301 to /careers/jobsearch.
import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';
import { jsonLdJobPosting } from './_platform.mjs';

export const hosts = ['www.accenture.com'];
const PATH_RE = /^\/[a-z]{2}-[a-z]{2}\/careers\/jobdetails\/?$/i;

const parse = url => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'www.accenture.com' && PATH_RE.test(u.pathname) && u.searchParams.get('id') ? u : null;
  } catch { return null; }
};

/** Pure: page HTML -> {text} | null. `qualifications` is skipped: it is the education
 * line (already in the description) plus fraud-notice/EEO boilerplate. */
export function accentureToText(html) {
  const jp = jsonLdJobPosting(html);
  const body = htmlToTextFull(jp && jp.description);
  return body ? { text: joinParts([jp.title, body]) } : null;
}

export default {
  id: 'accenture',
  hosts,
  matches: job => !!parse(job.url),
  async fetch(job, ctx) {
    const u = parse(job.url);
    u.hash = '';
    let html;
    try {
      html = await fetchTextWithRetry(ctx, u.href, {
        headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'text/html' },
        redirect: 'manual', timeoutMs: 20_000,
      }, { retries: 1 });
    } catch (err) {
      if (err.status === 404 || err.status === 410 || (err.status >= 300 && err.status < 400)) return { text: '', closed: true };
      throw err;
    }
    return accentureToText(html);
  },
};
