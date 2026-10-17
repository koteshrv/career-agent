// Infosys (career.infosys.com/jobdesc?jobReferenceCode=...) is an Angular shell. The page
// GETs intapgateway.infosysapps.com/.../getJobDesc?referenceCode=<code> and renders that
// JSON; an unknown code still answers 200, with postingId 0 and every field null.
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { joinParts } from './_text.mjs';

export const hosts = ['career.infosys.com'];
const API = 'https://intapgateway.infosysapps.com/careersci/search/intapjbsrch/getJobDesc';

const code = url => {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'career.infosys.com' || !/^\/jobdesc\/?$/.test(u.pathname)) return null;
    const c = u.searchParams.get('jobReferenceCode');
    return c && /^[\w-]+$/.test(c) ? c : null;
  } catch { return null; }
};

// The fields are plain text with their own newlines and "•\t" bullets.
const field = (heading, v) => {
  const t = String(v || '').trim();
  return t && (heading ? `${heading}\n${t}` : t);
};

/** Pure: getJobDesc JSON -> {text, final} | {text:'', closed}. Exported for tests. */
export function parseInfosysJob(j) {
  if (!j || !j.postingId || !j.postingTitle) return { text: '', closed: true };
  const facts = [j.roleDesignation && `Role: ${j.roleDesignation}`, j.unit && `Unit: ${j.unit}`,
    j.city && `Location: ${[j.city, j.country].filter(Boolean).join(', ')}`,
    j.minExperienceLevel != null && j.maxExperienceLevel != null && `Experience: ${j.minExperienceLevel}-${j.maxExperienceLevel} years`]
    .filter(Boolean).join(' | ');
  const body = joinParts([
    field('', j.postingDesc),
    field('Responsibilities', j.rolesResponsibilities),
    field('Technical and Professional Requirements', j.techRequirement),
    field('Preferred Skills', j.preferredSkills),
    field('Additional Responsibilities', j.addResponsibility),
    field('Educational Requirements', j.educationalRequirement),
    field('Generic Skills', j.genericSkills),
  ]);
  return { text: body ? joinParts([j.postingTitle, facts, body]) : '', final: true };  // the record the page renders
}

export default {
  id: 'infosys',
  hosts,
  matches: job => !!code(job.url),
  async fetch(job, ctx) {
    const j = await fetchJsonWithRetry(ctx, `${API}?referenceCode=${encodeURIComponent(code(job.url))}`, {
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'application/json, text/plain, */*',
        origin: 'https://career.infosys.com', referer: 'https://career.infosys.com/' },
      redirect: 'error', timeoutMs: 15_000,
    }, { retries: 1 });
    return parseInfosysJob(j);
  },
};
