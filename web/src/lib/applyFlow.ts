import type { Job } from './api';
import { STATUS_CONFIG, type TrackedApplication } from '../types/tracker';
import { accountUserId, addTrackedApplication, getStoredApplications, SYNC_EVENT, updateApplicationStatus } from './profileStorage';
import { track } from './track';
import { checkShouldAskApplied, recordApplyTap } from './applyPromptLogic';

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

/** Call when the user leaves for the employer's site. */
export function noteApplyTap(jobId: string) {
  track('apply_click', { job_id: jobId });
  recordApplyTap(jobId);
}

/** True at most once per job: back from this job's apply link and not marked applied yet. */
export function shouldAskApplied(job: Job, signedIn = Boolean(accountUserId())): boolean {
  return checkShouldAskApplied(job.id, {
    signedIn,
    alreadyApplied: isApplied(trackedFor(getStoredApplications(), job)),
  });
}
