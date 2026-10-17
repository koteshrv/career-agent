// Phenom People career sites (careers.allianz.com, careers.nttdata.com, Virtusa, ...):
// /<country>/<lang>/job/<id>/<slug>. The SSR page embeds `phApp.ddo = {...}` whose
// jobDetail.data.job carries the JD as HTML; the stored listing text was the
// entity-escaped teaser that failed the quality gate 99% of the time. A removed
// posting answers 410 (jobDetail.hits 0).
import { fetchPage, jsonAfter, onPlatform, providerHosts } from './_platform.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = providerHosts('phenom');
const RE = /^https:\/\/[^/?#]+(?:\/[^/?#]+)*\/[a-z]{2,8}\/[a-z]{2}(?:[-_][a-z]{2})?\/job\/[\w-]+(?:[/?#]|$)/i;

/** Pure: Phenom job page HTML -> {text, final} | {text:'', closed} | null. Exported for tests. */
export function parsePhenomPage(html) {
  const jd = jsonAfter(html, 'phApp.ddo = ')?.jobDetail;
  if (!jd) return null;  // not the page shape we know: let the page tiers try
  const job = jd.data && jd.data.job;
  if (!job || jd.hits === 0) return { text: '', closed: true };
  const body = htmlToTextFull(job.description) || htmlToTextFull(job.ml_Description);
  // The page renders exactly this record: no JD here means none on the page either.
  return { text: body ? joinParts([htmlToTextFull(job.title), body]) : '', final: true };
}

export default {
  id: 'phenom',
  hosts,
  matches: job => onPlatform(job, 'phenom', hosts, RE),
  async fetch(job, ctx) {
    try {
      return parsePhenomPage(await fetchPage(ctx, job.url));
    } catch (err) {
      if (err.status === 404 || err.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
