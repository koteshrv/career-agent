// Radancy / TalentBrew (jobs.citi.com, search.jobs.barclays, jobs.intuit.com, ...):
// /job/<city>/<slug>/<org id>/<job id>. The page is server rendered and calls no
// JSON API for the posting; it embeds the full JD as schema.org JobPosting JSON-LD
// (used first) and in the .ats-description container (fallback). A removed posting
// is a 404 "Custom Job Error" page.
import { fetchPage, innerHtmlAll, jsonLdJobPosting, onPlatform, providerHosts } from './_platform.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = providerHosts('radancy');
const RE = /^https:\/\/[^/?#]+\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?job\/[^/?#]+\/[^/?#]+\/\d+\/\d+\/?(?:[?#]|$)/i;

/** Pure: TalentBrew job page HTML -> {text} | null. Exported for tests. */
export function parseTalentBrewPage(html, title = '') {
  const ld = jsonLdJobPosting(html);
  const body = htmlToTextFull(ld?.description) || htmlToTextFull(innerHtmlAll(html, /class="[^"]*\bats-description\b/)[0]);
  return body ? { text: joinParts([htmlToTextFull(ld?.title) || title, body]) } : null;
}

export default {
  id: 'radancy',
  hosts,
  matches: job => onPlatform(job, 'radancy', hosts, RE),
  async fetch(job, ctx) {
    try {
      return parseTalentBrewPage(await fetchPage(ctx, job.url), job.title);
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
