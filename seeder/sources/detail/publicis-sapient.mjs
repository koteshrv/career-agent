// Publicis Sapient (careers.publicissapient.com/job-details/<slug>) is an AEM page
// whose JSON-LD JobPosting carries only a ~200-char "..." teaser. The full JD is
// in the job-details component's data-react-props attribute (entity-escaped
// JSON), which the page's React bundle renders: jobDescriptionSection,
// qualificationDescriptionSection, additionalInformationSection.
import { decodeEntities } from '../providers/_html-entities.mjs';
import { fetchPage } from './_platform.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['careers.publicissapient.com'];
const PATH_RE = /^\/job-details\/[A-Za-z0-9._~%-]+\/?$/;

const isJobUrl = url => {
  try { const u = new URL(url); return u.hostname === 'careers.publicissapient.com' && PATH_RE.test(u.pathname); }
  catch { return false; }
};

/** Pure: job page HTML -> {text} | null (no props, or no JD body). Exported for tests. */
export function parsePublicisJob(html) {
  const raw = html.match(/data-cmp-is="careerjobdetailstemplate"[^>]*?data-react-props='([^']*)'/)?.[1];
  if (!raw) return null;
  let p;
  try { p = JSON.parse(decodeEntities(raw)); } catch { return null; }
  const sec = s => { const t = htmlToTextFull(s?.body); return t && (s.title ? `${s.title}\n${t}` : t); };
  const jd = sec(p.jobDescriptionSection);
  if (!jd) return null;
  return { text: joinParts([p.title, p.description, jd, sec(p.qualificationDescriptionSection), sec(p.additionalInformationSection)]) };
}

export default {
  id: 'publicis-sapient',
  hosts,
  matches: job => isJobUrl(job.url),
  async fetch(job, ctx) {
    return parsePublicisJob(await fetchPage(ctx, job.url));
  },
};
