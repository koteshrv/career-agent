// Spire.AI (spire2grow) portals are Flutter canvas apps (no DOM text). The portal
// resolves its workspace id from its host and GETs
// io.spire2grow.com/ies/v1/p/requisition/displayId/<id> with a `workspaceid` header
// (same API as providers/spire2grow.mjs). The payload also carries recruiter
// name/email; only the JD fields below are read. Only jobs.myntra.com is a known
// tenant today; any other tenant is matched via ats_provider === 'spire2grow'.
import { fetchJsonWithRetry, fetchTextWithRetry } from '../providers/_http.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

export const hosts = ['jobs.myntra.com'];
const API = 'https://io.spire2grow.com/ies/v1/p';
const TERMINAL = /^(closed|filled|cancell?ed|inactive|expired|archived|on_?hold)$/i;

/** @returns {{host:string, id:string}|null} */
export function parseSpireUrl(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^\/jobs\/([^/]+)\/?$/);
    return u.protocol === 'https:' && m ? { host: u.hostname, id: decodeURIComponent(m[1]) } : null;
  } catch { return null; }
}

/** Pure: requisition payload -> {text, closed}. Exported for tests. */
export function parseSpireJob(j) {
  if (!j || typeof j !== 'object') return null;
  const jd = htmlToTextFull(j.jobDescription);
  const exp = j.requiredExperienceInMonths;
  const years = n => (Number.isFinite(n) ? +(n / 12).toFixed(1) : null);
  const facts = [
    j.employmentType && String(j.employmentType).replace(/_/g, ' ').toLowerCase(),
    j.jobType && String(j.jobType).toLowerCase(),
    exp && years(exp.from) !== null && `Experience: ${years(exp.from)}-${years(exp.to)} years`,
    Array.isArray(j.jobLocation) && j.jobLocation.length
      && `Location: ${j.jobLocation.map(l => l?.fqLocationName || [l?.city, l?.state, l?.country].filter(Boolean).join(', ')).filter(Boolean).join(' | ')}`,
  ].filter(Boolean).join(' | ');
  const skills = Array.isArray(j.skills) && j.skills.length
    ? `Skills: ${j.skills.map(s => s?.skill).filter(Boolean).join(', ')}` : '';
  const closed = TERMINAL.test(j.jobStatus?.statusCode || '') || TERMINAL.test(j.jobPosting?.status || '');
  if (!jd) return closed ? { text: '', closed } : null;
  return { text: joinParts([j.jobTitle, facts, jd, skills]), closed };
}

export default {
  id: 'spire2grow',
  hosts,
  matches: job => !!parseSpireUrl(job.url) && (job.ats_provider === 'spire2grow' || hosts.includes(new URL(job.url).hostname)),
  async fetch(job, ctx) {
    const t = parseSpireUrl(job.url);
    if (!t) return null;
    try {
      const ws = String(await fetchTextWithRetry(ctx, `${API}/workspaceId?domain=${encodeURIComponent(t.host)}`,
        { redirect: 'error', timeoutMs: 12_000 }, { retries: 1 })).trim();
      if (!/^[\w-]{1,100}$/.test(ws)) return null;
      const j = await fetchJsonWithRetry(ctx, `${API}/requisition/displayId/${encodeURIComponent(t.id)}`, {
        headers: { workspaceid: ws, accept: 'application/json' }, redirect: 'error', timeoutMs: 15_000,
      }, { retries: 1 });
      return parseSpireJob(j);
    } catch (err) {
      if (err?.status === 404 || err?.status === 410) return { text: '', closed: true };
      throw err;
    }
  },
};
