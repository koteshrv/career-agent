import type { Job } from './api';
import { STATUS_CONFIG, type TrackedApplication } from '../types/tracker';
import { accountUserId, addTrackedApplication, getStoredApplications, SYNC_EVENT, updateApplicationStatus } from './profileStorage';
import { track } from './track';

/** Applying from a phone, where no extension fills the employer's form: the "Applied?" check and its pipeline write. */

/** Below lg the reading pane replaces the list: a phone or a narrow window, where no extension fills the form. */
export const isPhoneWidth = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches;

/** The pipeline entry for this posting, matched by id or by its URL. */
export const trackedFor = (apps: TrackedApplication[], job: Job) =>
  apps.find((a) => a.id === job.id || (Boolean(a.url) && (a.url === job.url || a.url === job.apply_url)));

export const isApplied = (app?: TrackedApplication) => Boolean(app && (app.status === 'APPLIED' || app.status === 'INTERVIEWING' || app.status === 'OFFER'));

/** The pipeline stage's own label (Applied, Interviewing, Offer): the board and every badge read STATUS_CONFIG. */
export const stageLabel = (app: TrackedApplication) => STATUS_CONFIG[app.status].label;

/**
 * Moves the posting to APPLIED in the account's pipeline (the one the Pipeline page reads). Adds it first if it is not
 * tracked yet.
 */
export function markApplied(job: Job) {
  const tracked = trackedFor(getStoredApplications(), job);
  if (tracked) updateApplicationStatus(tracked.id, 'APPLIED');
  else addTrackedApplication({ id: job.id, company: job.company, title: job.title, url: job.url, location: job.location || undefined, atsProvider: job.ats_provider, status: 'APPLIED' });
  // Every useStoredApplications on the page (this button, the return prompt) re-reads.
  window.dispatchEvent(new Event(SYNC_EVENT));
}

export const APPLIED_TOAST = 'Marked as applied. It is in your pipeline with a follow-up in three days.';

const PENDING = 'careeragent_apply_pending'; // sessionStorage: the job whose "Apply on X's site" was just tapped
const ASKED = 'careeragent_applied_asked'; // localStorage: jobs already asked about, so it never asks twice

const askedIds = (): string[] => {
  try { return JSON.parse(localStorage.getItem(ASKED) || '[]'); } catch { return []; }
};

/** Call when the user leaves for the employer's site. */
export function noteApplyTap(jobId: string) {
  track('apply_click', { job_id: jobId });
  try { sessionStorage.setItem(PENDING, jobId); } catch { /* storage blocked: no prompt, nothing lost */ }
}

/** True at most once per job: back from this job's apply link, on a phone, and not marked applied yet. */
export function shouldAskApplied(job: Job): boolean {
  try {
    if (sessionStorage.getItem(PENDING) !== job.id) return false;
    // The pipeline is the account's: signed out there is nothing to mark.
    if (!accountUserId()) return false;
    sessionStorage.removeItem(PENDING);
    const asked = askedIds();
    if (!isPhoneWidth() || asked.includes(job.id) || isApplied(trackedFor(getStoredApplications(), job))) return false;
    localStorage.setItem(ASKED, JSON.stringify([...asked, job.id].slice(-500)));
    return true;
  } catch {
    return false;
  }
}
