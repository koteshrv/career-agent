/**
 * The pipeline, backed by the local backend instead of this browser.
 * Installed through setApplicationStore() in selfhosted builds (the same seam
 * setSaasClient() uses), so Pipeline, Header, BottomTabs and Settings keep
 * reading one synchronous array and never learn where it came from.
 *
 * A job's stage IS its row's `status` in .data/jobs.db — there is no second
 * copy to sync. read() serves a cache; loads and writes refresh it and fire
 * SYNC_EVENT, which useStoredApplications() already listens for.
 */
import { get, post, put } from './client';
import { notifySync, type ApplicationStore } from '../profileStorage';
import type { ApplicationStatus, TrackedApplication } from '../../types/tracker';

/** A row of the local jobs table, as backend/database/schemas.py Job serialises it. */
interface LocalJob {
  id: number;
  company: string;
  title: string;
  url: string;
  location: string | null;
  status: string;
  notes: string | null;
  external_id: string | null;
  created_at: string;
  updated_at: string | null;
  applied_at: string | null;
  last_follow_up_at: string | null;
  follow_up_snoozed_until: string | null;
}

/** Legacy and backend-written statuses folded onto the five the board shows. */
const TO_STAGE: Record<string, ApplicationStatus> = {
  SAVED: 'SAVED',
  EVALUATED: 'SAVED',
  APPLIED: 'APPLIED',
  RESPONDED: 'APPLIED',
  INTERVIEWING: 'INTERVIEWING',
  INTERVIEW: 'INTERVIEWING',
  OFFER: 'OFFER',
  HIRED: 'OFFER',
  ARCHIVED: 'ARCHIVED',
  REJECTED: 'ARCHIVED',
  DISCARDED: 'ARCHIVED',
};
/** Everything the pipeline claims; anything else (NEW, IGNORED, TRASH) is just feed. */
const PIPELINE_STATUSES = Object.keys(TO_STAGE).join(',');
/** Taking a job out of the pipeline returns it to the feed rather than deleting it. */
const UNSTAGED = 'NEW';
const DAY = 24 * 60 * 60 * 1000;

let cache: TrackedApplication[] = [];
let rows = new Map<string, LocalJob>();
let loading: Promise<void> | null = null;

const iso = (ms: number) => new Date(ms).toISOString();

function toApplication(job: LocalJob): TrackedApplication {
  const applied = job.applied_at || job.created_at;
  return {
    id: String(job.id),
    company: job.company,
    title: job.title,
    location: job.location || undefined,
    // Hand-added jobs with no link get a synthetic one; do not offer to open it.
    url: job.url?.startsWith('local://') ? '' : job.url,
    status: TO_STAGE[(job.status || '').toUpperCase()] || 'SAVED',
    appliedDate: applied,
    followUpDate: job.follow_up_snoozed_until || iso(Date.parse(applied) + 3 * DAY),
    followedUp: Boolean(job.last_follow_up_at),
    notes: job.notes || undefined,
    updatedAt: job.updated_at || job.created_at,
  };
}

/** Everything a stage change has to persist. */
function payload(app: TrackedApplication, row?: LocalJob) {
  const submitted = app.status === 'APPLIED' || app.status === 'INTERVIEWING' || app.status === 'OFFER';
  return {
    status: app.status,
    notes: app.notes ?? null,
    last_follow_up_at: app.followedUp ? app.updatedAt : null,
    follow_up_snoozed_until: app.followUpDate ?? null,
    // Stamp the application date the first time a job reaches a submitted stage.
    ...(submitted && !row?.applied_at ? { applied_at: new Date().toISOString() } : {}),
  };
}

export async function loadApplications(): Promise<void> {
  const list = await get<LocalJob[]>(`/api/jobs?status=${PIPELINE_STATUSES}&limit=1000`);
  rows = new Map(list.map((j) => [String(j.id), j]));
  cache = list.map(toApplication).sort((a, b) => Date.parse(b.appliedDate) - Date.parse(a.appliedDate));
  notifySync();
}

function reload() {
  loading = loadApplications().catch((err) => {
    console.error('Could not read the pipeline from the local backend:', err);
  });
  return loading;
}

export const serverApplicationStore: ApplicationStore = {
  read: () => {
    if (!loading) reload();
    return cache;
  },

  write: (next) => {
    const before = new Map(cache.map((a) => [a.id, a]));
    // Optimistic: the board redraws now, the server confirms on the reload below.
    cache = next;
    notifySync();

    const creates: TrackedApplication[] = [];
    const stages = new Map<ApplicationStatus, string[]>();
    const writes: Promise<unknown>[] = [];

    for (const app of next) {
      const prev = before.get(app.id);
      if (prev && JSON.stringify(prev) === JSON.stringify(app)) continue;
      if (!/^\d+$/.test(app.id)) {
        creates.push(app); // added by hand: no row for it yet
      } else if (prev && JSON.stringify({ ...prev, status: app.status }) === JSON.stringify(app)) {
        stages.set(app.status, [...(stages.get(app.status) || []), app.id]); // stage move only
      } else {
        writes.push(put(`/api/jobs/${app.id}`, payload(app, rows.get(app.id))));
      }
    }

    // Removing a job: delete the ones the user typed in, un-stage the scraped ones.
    const kept = new Set(next.map((a) => a.id));
    const gone = [...before.keys()].filter((id) => !kept.has(id));
    const typedIn = gone.filter((id) => rows.get(id)?.external_id === 'manual').map(Number);
    const scraped = gone.filter((id) => rows.get(id)?.external_id !== 'manual').map(Number);
    if (typedIn.length) writes.push(post('/api/jobs/bulk-delete', { ids: typedIn }));
    if (scraped.length) writes.push(post('/api/jobs/bulk-status', { ids: scraped, status: UNSTAGED }));

    for (const [status, ids] of stages) writes.push(post('/api/jobs/bulk-status', { ids: ids.map(Number), status }));
    for (const app of creates) {
      writes.push(post('/api/jobs', { company: app.company, title: app.title, url: app.url, location: app.location, status: app.status, notes: app.notes }));
    }

    Promise.all(writes)
      .catch((err) => console.error('Could not save the pipeline change:', err))
      .then(reload);
  },
};
