// EPAM (careers.epam.com/<lang>/vacancy/<slug>_<locale>): a Next.js page whose
// __NEXT_DATA__ props.pageProps.job is the same record the search API lists. Its
// `description` is only the intro paragraph; the duties and requirements live in
// `category` lists, so both this fetcher and providers/epam.mjs build the JD with
// epamToText(). A withdrawn vacancy redirects (308) to /<lang>/jobs.
import { BROWSER_LIKE_USER_AGENT, fetchTextWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['careers.epam.com'];
const RE = /^https:\/\/careers\.epam\.com\/[a-z]{2}(?:-[a-z]{2})?\/vacancy\/[^/?#]+\/?(?:[?#]|$)/i;

const SECTIONS = [
  ['about_the_project', 'About the project'], ['about_the_customer', 'About the customer'],
  ['responsibilities', 'Responsibilities'], ['requirements', 'Requirements'],
  ['nice_to_have', 'Nice to have'], ['technologies', 'Technologies'],
];

const section = (v, heading) => {
  const body = Array.isArray(v)
    ? v.map(x => htmlToTextFull(String(x ?? ''))).filter(Boolean).map(x => `- ${x}`).join('\n')
    : htmlToTextFull(v);
  return body && `${heading}\n${body}`;
};

/** @param {any} job - search-API row or pageProps.job @returns {string} JD text without the title */
export function epamToText(job) {
  const cat = (job && job.category) || {};
  return joinParts([htmlToTextFull(job && job.description), ...SECTIONS.map(([k, h]) => section(cat[k], h))]);
}

/** Pure: page HTML -> {text, final} | {text:'', closed} | null. Exported for tests. */
export function parseEpamPage(html) {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html || '');
  let job;
  try { job = m && JSON.parse(m[1]).props.pageProps.job; } catch { return null; }
  if (!job) return null;
  if (job.is_expired === true || job.is_hidden === true) return { text: '', closed: true };
  const body = epamToText(job);
  return { text: body ? joinParts([job.name, body]) : '', final: true };  // the record the page renders
}

export default {
  id: 'epam',
  hosts,
  matches: job => RE.test(job.url || ''),
  async fetch(job, ctx) {
    let html;
    try {
      html = await fetchTextWithRetry(ctx, job.url.split('#')[0], {
        headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'text/html' }, redirect: 'manual', timeoutMs: 20_000,
      }, { retries: 1 });
    } catch (err) {
      if (err.status === 404 || err.status === 410 || (err.status >= 300 && err.status < 400)) return { text: '', closed: true };
      throw err;
    }
    return parseEpamPage(html);
  },
};
