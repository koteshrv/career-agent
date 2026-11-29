import type { JobDetails } from '../types';
import { requestTab } from './messages';

const JUNK_COMPANY = /^(job_?app|careers?|jobs?|company|greenhouse employer|lever|ashby)$/i;
const JUNK_TITLE = /^(job opportunity|position|careers?)$/i;
const ATS_HOST = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com)$/;
const onAts = (j: JobDetails) => { try { return ATS_HOST.test(new URL(j.url).hostname); } catch { return false; } };
const good = (j: JobDetails) => j.atsType !== 'generic' && !JUNK_TITLE.test(j.title.trim());

/**
 * One job from what every frame of a tab reported (a company page embeds the Greenhouse form in an iframe, and each frame
 * knows a different part): fields from the first recognised posting, the longest description of any frame, and the tab's
 * own URL when the posting came from a frame on another site (an iframe URL carries a token that changes every load, which
 * would give the same job a new identity, and a new score, each time).
 */
export function mergeJobs(jobs: JobDetails[], tabUrl: string): JobDetails | null {
  if (!jobs.length) return null;
  // A company page that embeds the form also matches (gh_jid in its URL) and reads its own heading and a stray .company element; the frame on the ATS host knows the real posting.
  const best = { ...(jobs.find((j) => good(j) && onAts(j)) ?? jobs.find(good) ?? jobs[0]) };
  const description = jobs.map((j) => j.description ?? '').sort((a, b) => b.length - a.length)[0];
  if (description) best.description = description;
  if (!best.company || JUNK_COMPANY.test(best.company.trim())) best.company = jobs.map((j) => j.company).find((c) => c && !JUNK_COMPANY.test(c.trim())) ?? best.company;
  try {
    if (new URL(best.url).host !== new URL(tabUrl).host) best.url = tabUrl.split('#')[0];
  } catch {}
  return best;
}

/** Asks every frame of the tab for its view of the job, then merges them. Null: nothing on the page looks like a posting. */
export async function scanJob(tabId: number, tabUrl: string): Promise<JobDetails | null> {
  let frames: number[] = [0];
  try {
    const r = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => 1 });
    frames = r.map((x) => x.frameId);
  } catch {}
  const answers = await Promise.all(frames.map((f) => requestTab<JobDetails | null>(tabId, { type: 'EXTRACT_JOB_DETAILS' }, f)));
  return mergeJobs(answers.flatMap((a) => (a?.ok && a.data ? [a.data] : [])), tabUrl);
}
