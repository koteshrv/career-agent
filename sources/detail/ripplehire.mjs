// RippleHire boards (<tenant>.ripplehire.com/candidate/?token=...#detail/job/<jobSeq>) are a
// Backbone shell; the list API carries no description. The page's job view GETs
// /candidate/candidatejobdetail?token=&jobSeq= (JSON when asked for it, XML otherwise).
// jobStatus says whether the posting is open; an unknown jobSeq is an HTTP 500.
import { BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['ripplehire.com'];

const parse = url => {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/^[a-z0-9-]+\.ripplehire\.com$/i.test(u.hostname) || !u.pathname.startsWith('/candidate')) return null;
    const token = u.searchParams.get('token');
    const id = /^#detail\/job\/(\d+)/.exec(u.hash)?.[1];
    return token && id ? { host: u.hostname, token, id } : null;
  } catch { return null; }
};

/** Pure: candidatejobdetail JSON -> {text, final} | {text:'', closed}. Exported for tests. */
export function parseRippleHireJob(d, id) {
  const j = d && d.jobVO;
  if (!j || String(j.jobSeq) !== String(id)) return { text: '', closed: true };
  if (j.jobStatus && j.jobStatus !== 'ACTIVE') return { text: '', closed: true };
  const desc = htmlToTextFull(j.jobDesc);
  const skills = j.jobSkills && !/^refer to the job description$/i.test(j.jobSkills.trim()) ? j.jobSkills : '';
  const facts = [(j.locations || j.jobLocation) && `Location: ${j.locations || j.jobLocation}`,
    j.jobReqExp && `Experience: ${j.jobReqExp}`, skills && `Skills: ${skills}`].filter(Boolean).join(' | ');
  // The page renders exactly this record: no JD here means none on the page either.
  return { text: desc ? joinParts([j.jobTitle, facts, desc]) : '', final: true };
}

export default {
  id: 'ripplehire',
  hosts,
  matches: job => !!parse(job.url),
  async fetch(job, ctx) {
    const { host, token, id } = parse(job.url);
    const qs = new URLSearchParams({ token, jobSeq: id, source: 'CAREERSITE', lang: 'en' });
    const d = await fetchJsonWithRetry(ctx, `https://${host}/candidate/candidatejobdetail?${qs}`, {
      headers: { 'user-agent': BROWSER_LIKE_USER_AGENT, accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      redirect: 'error', timeoutMs: 15_000,
    }, { retries: 1 });
    return parseRippleHireJob(d, id);
  },
};
