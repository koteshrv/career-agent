import { useSyncExternalStore } from 'react';
import type { CandidateProfile } from '../types/profile';
import { DEFAULT_PROFILE, profileReadyForAi } from '../types/profile';
import type { TrackedApplication, ApplicationStatus, ReplyEntry } from '../types/tracker';
import { statusAfterReply, updateReplyEntry, deleteReplyEntry, parseReplies } from './replies';
import type { JobEvaluation } from './evaluations';
import type { SavedDraft } from './drafts';
import type { SearchDefaults } from './jobQuery';
import { markExtensionSeen, sendExtensionMessage, trackExtensionApplications, type ExtensionState } from './extensionBridge.ts';
import { ApiError, saas, type AccountImport, type ServerScore } from './saas/client';
import { createSyncQueue, type SyncState } from './syncQueue.ts';
import { safeHttpUrl } from './utils.ts';

/**
 * The signed-in account's personal data, held in memory and kept in the account (career-agent-api src/saas/sync.ts):
 * the full profile with search defaults and pins (one document), the pipeline, scores and drafts. Nothing personal
 * is written to this browser. Signed out (or still loading) everything reads empty and writes do nothing; the
 * pages ask to sign in.
 *
 * Pages read synchronously and re-read on events: SYNC_EVENT (profile, search defaults, pipeline, loading), and
 * their own events for scores, drafts and pins. loadAccount() runs on sign-in, refreshAccount() when the tab regains
 * focus, so a change on another device shows here too.
 *
 * The extension keeps its own copy until its next version reads the account: every profile and pipeline change is
 * pushed to it, and hydrateFromExtension() takes in what it saved since this browser last synced.
 */
export const SYNC_EVENT = 'careeragent_sync';
export const EVALUATIONS_EVENT = 'careeragent_evaluations_updated';
export const DRAFTS_EVENT = 'careeragent_drafts_updated';
export const PINS_EVENT = 'careeragent_foryou_updated';
const ERROR_EVENT = 'careeragent_sync_error';
const ALL_EVENTS = [SYNC_EVENT, EVALUATIONS_EVENT, DRAFTS_EVENT, PINS_EVENT];

const EMPTY_FILTERS: SearchDefaults = { roles: '', keywords: '', excludes: '', location: '' };
const DRAFTS_KEEP = 24;

interface Data {
  /** null: the account has no profile yet. */
  profile: CandidateProfile | null;
  filters: SearchDefaults;
  pins: string[];
  applications: TrackedApplication[];
  evaluations: Record<string, JobEvaluation>;
  drafts: Record<string, SavedDraft>;
}
const EMPTY: Data = { profile: null, filters: EMPTY_FILTERS, pins: [], applications: [], evaluations: {}, drafts: {} };

let userId: string | null = null;
let loaded = false;
/** The last load failed: the pages offer a retry and stay read-only. */
let loadFailed = false;
let data: Data = EMPTY;
/** Writes in flight, waiting for a retry or still debounced: a refresh then would put back what was just changed. */
const SYNC_STATE_EVENT = 'careeragent_sync_state';
/** A 4xx will not pass on a retry; network errors, 5xx, 408 and 429 might. */
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 408 || e.status === 429;
const queue = createSyncQueue({
  onChange: () => window.dispatchEvent(new Event(SYNC_STATE_EVENT)),
  onError: (key, err) => failed(key.startsWith('details') ? 'your profile' : key.startsWith('draft:') ? 'the draft' : 'the pipeline', err),
  retryable,
});
const waiting = () => Boolean(detailsTimer) || draftTimers.size > 0;
const unsaved = () => queue.unsaved() || waiting();
/** saved / saving / failed: failed means a write is waiting for a retry (offline, or the API is down). */
export const getSyncState = (): SyncState => (queue.state() === 'saved' && waiting() ? 'saving' : queue.state());
export const useSyncState = () => useSyncExternalStore(subscribe([SYNC_STATE_EVENT]), getSyncState);

const emit = (...events: string[]) => events.forEach((e) => window.dispatchEvent(new Event(e)));
const ts = (iso?: string) => (iso ? Date.parse(iso) || 0 : 0);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isJson = (s: string) => { try { JSON.parse(s); return true; } catch { return false; } };
/** Writes need the account loaded: before that, a write would replace the account's copy with an empty one. */
const writable = () => Boolean(userId && loaded);

function subscribe(events: string[]) {
  return (cb: () => void) => {
    events.forEach((e) => window.addEventListener(e, cb));
    return () => events.forEach((e) => window.removeEventListener(e, cb));
  };
}

/** A failed save, for the toast in AuthProvider; the change stays on screen. */
function failed(what: string, err: unknown) {
  console.error(`Saving ${what} to the account failed:`, err);
  window.dispatchEvent(new CustomEvent(ERROR_EVENT, { detail: `Not saved to your account: ${err instanceof Error ? err.message : String(err)}` }));
}
export const onSyncError = (cb: (message: string) => void) => {
  const h = (e: Event) => cb((e as CustomEvent<string>).detail);
  window.addEventListener(ERROR_EVENT, h);
  return () => window.removeEventListener(ERROR_EVENT, h);
};

const extension = (req: Parameters<typeof sendExtensionMessage>[0]) => void sendExtensionMessage(req).catch(() => {});

// ---------------------------------------------------------------- hooks

const onSync = subscribe([SYNC_EVENT]);
const onEvaluations = subscribe([EVALUATIONS_EVENT]);
const onDrafts = subscribe([DRAFTS_EVENT]);
const onPins = subscribe([PINS_EVENT]);
/** Where a signed-in account's data stands. Signed out it reads 'loading' too; check the session first. */
export const useAccountStatus = () => useSyncExternalStore(onSync, (): 'loading' | 'ready' | 'error' => (loaded ? 'ready' : loadFailed ? 'error' : 'loading'));
export const useStoredProfile = () => useSyncExternalStore(onSync, getStoredProfile);
export const useSearchDefaults = () => useSyncExternalStore(onSync, () => data.filters);
export const useProfileReadyForAi = () => useSyncExternalStore(onSync, () => profileReadyForAi(getStoredProfile()));
export const useApplicationsStore = () => useSyncExternalStore(onSync, () => data.applications);
export const useEvaluationsStore = () => useSyncExternalStore(onEvaluations, () => data.evaluations);
export const useDraftsStore = () => useSyncExternalStore(onDrafts, () => data.drafts);
export const usePinsStore = () => useSyncExternalStore(onPins, () => data.pins);

// ---------------------------------------------------------------- loading

const fromScore = (s: ServerScore): JobEvaluation => ({
  id: s.id, score: s.score / 20, verdict: s.verdict ?? (s.score >= 75 ? 'PASS' : s.score >= 55 ? 'MARGINAL' : 'FAIL'),
  reason: s.reason ?? '', matches: s.matches ?? [], gaps: s.gaps ?? [], evaluatedAt: s.scoredAt,
});

async function fetchAccount(): Promise<Data> {
  const c = saas();
  const [details, pipeline, scores, drafts] = await Promise.all([c.getProfileDetails(), c.listPipeline(), c.listScores(), c.listDrafts()]);
  const d = details.details;
  return {
    profile: d?.profile ? { ...DEFAULT_PROFILE, ...d.profile } : null,
    filters: { ...EMPTY_FILTERS, ...d?.filters },
    pins: Array.isArray(d?.pins) ? d.pins.map(String) : [],
    applications: pipeline.items,
    evaluations: Object.fromEntries(scores.scores.map((s) => [s.id, fromScore(s)])),
    drafts: Object.fromEntries(drafts.drafts.slice(0, DRAFTS_KEEP).map((x) => [x.key, x])),
  };
}

/** Swaps in fresh data, telling only the pages whose part changed: a focus refresh must not reset a half-typed form. */
function replace(next: Data) {
  // A PDF rendered in this tab stays with its draft while the text is the same; the account renders it again on demand.
  const drafts = Object.fromEntries(Object.entries(next.drafts).map(([k, d]) => [k, { ...d, pdf: d.pdf ?? (data.drafts[k]?.text === d.text ? data.drafts[k]?.pdf : null) }]));
  const events = [
    ...(!loaded || !same([data.profile, data.filters, data.applications], [next.profile, next.filters, next.applications]) ? [SYNC_EVENT] : []),
    ...(!same(data.evaluations, next.evaluations) ? [EVALUATIONS_EVENT] : []),
    ...(!same(data.pins, next.pins) ? [PINS_EVENT] : []),
    ...(!same(Object.values(data.drafts).map((x) => [x.key, x.savedAt]), Object.values(drafts).map((x) => [x.key, x.savedAt])) ? [DRAFTS_EVENT] : []),
  ];
  data = { ...next, drafts };
  loaded = true;
  loadFailed = false;
  emit(...events);
}

let detailsTimer: ReturnType<typeof setTimeout> | undefined;
const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** On sign-in (and with null on sign-out): moves this browser's old copy into the account once, then loads it. */
let accountEmail = '';
export async function loadAccount(id: string | null, email?: string): Promise<void> {
  accountEmail = (email ?? '').trim().toLowerCase();
  if (id !== userId) {
    clearTimeout(detailsTimer);
    detailsTimer = undefined;
    draftTimers.forEach(clearTimeout);
    draftTimers.clear();
    queue.clear();
    userId = id;
    loaded = false;
    loadFailed = false;
    data = EMPTY;
    emit(...ALL_EVENTS);
  }
  if (!id) return;
  try {
    // A failed upload keeps the local copies for the next sign-in; it must not keep the account from loading.
    await uploadBrowserCopy(id).catch((err) => failed('what this browser saved before', err));
    const next = await fetchAccount();
    if (userId !== id) return; // signed out meanwhile
    if (!unsaved()) replace(next); // a write waiting for a retry (or made while loading) is newer than this copy
    void hydrateFromExtension().then(() => uploadExtensionAnswers(id));
  } catch (err) {
    console.error('Loading the account failed:', err);
    if (userId === id && !loaded) {
      // Read-only (writable() is false), so nothing replaces the account's copy; a retry or the next focus loads again.
      loadFailed = true;
      emit(SYNC_EVENT);
    }
  }
}

/** When the tab regains focus: what another device changed. Skipped while this tab has writes in flight. */
export async function refreshAccount(): Promise<void> {
  const id = userId;
  if (!id || unsaved()) return;
  if (!loaded) return loadAccount(id);
  try {
    const next = await fetchAccount();
    if (userId === id && !unsaved()) replace(next);
  } catch { /* offline: keep what is on screen */ }
}

// ---------------------------------------------------------------- the one-time upload

/** What this browser kept before the account did. UI preferences (theme, palette, onboarding) are not on this list. */
export const LEGACY_KEYS = {
  profile: 'careeragent_candidate_profile',
  applications: 'careeragent_tracked_applications',
  deleted: 'careeragent_deleted_application_ids',
  filters: 'careeragent_global_filters',
  evaluations: 'careeragent_evaluations',
  pins: 'careeragent_foryou_pins',
  drafts: 'careeragent_drafts',
} as const;

export const hasBrowserCopy = () => {
  try {
    return Object.values(LEGACY_KEYS).some((k) => k !== LEGACY_KEYS.deleted && localStorage.getItem(k) !== null);
  } catch {
    return false;
  }
};

const STATUSES = ['SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED'];
const DRAFT_KINDS = ['resume', 'cover_letter', 'cold_email', 'referral'];
const VERDICTS = ['PASS', 'MARGINAL', 'FAIL'];
const cut = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const cutList = (v: unknown, items: number, n: number) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, items).map((x) => x.slice(0, n)) : undefined);

/** Old entries held to the import's limits (career-agent-api src/saas/sync.ts), so one odd record cannot fail the whole upload. */
export function cleanPipeline(list: unknown[]): TrackedApplication[] {
  return list.filter((a): a is TrackedApplication => Boolean(a && typeof a === 'object' && /^[\w.:-]{1,64}$/.test(String((a as TrackedApplication).id)) && STATUSES.includes((a as TrackedApplication).status)))
    .slice(0, 2000)
    .map((a) => ({
      ...a, company: cut(a.company, 300) ?? '', title: cut(a.title, 300) ?? '', location: cut(a.location, 300), url: safeHttpUrl(cut(a.url, 2048)) ?? '',
      salary: cut(a.salary, 128), notes: cut(a.notes, 5000), contactName: cut(a.contactName, 300), contactEmail: cut(a.contactEmail, 300),
      atsProvider: cut(a.atsProvider, 32), appliedDate: cut(a.appliedDate, 40) ?? '', followUpDate: cut(a.followUpDate, 40), updatedAt: cut(a.updatedAt, 40) ?? '',
      followedUp: a.followedUp === true,
      replies: parseReplies(a.replies),
    }));
}

/** An import body from the old browser keys, read through `raw` (localStorage, or a backup file's `web` part). */
export function importFromKeys(raw: (key: string) => string | null | undefined): AccountImport {
  const read = (k: string): unknown => {
    try {
      const v = raw(k);
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  };
  const body: AccountImport = {};
  const profile = read(LEGACY_KEYS.profile) as Partial<CandidateProfile> | null;
  const filters = read(LEGACY_KEYS.filters) as Partial<SearchDefaults> | null;
  const pins = read(LEGACY_KEYS.pins);
  if (profile || filters || (Array.isArray(pins) && pins.length)) {
    // The resume's text is the bulk of a profile; the account takes a document of at most 400,000 characters.
    const p = { ...DEFAULT_PROFILE, ...profile, ...(typeof profile?.resumeText === 'string' ? { resumeText: profile.resumeText.slice(0, 100_000) } : {}) };
    body.details = { profile: p, filters: { ...EMPTY_FILTERS, ...filters }, pins: Array.isArray(pins) ? pins.map(String).slice(0, 200) : [] };
  }
  const apps = read(LEGACY_KEYS.applications);
  if (Array.isArray(apps) && apps.length) body.pipeline = cleanPipeline(apps);
  const evals = read(LEGACY_KEYS.evaluations);
  if (evals && typeof evals === 'object') {
    body.scores = Object.values(evals as Record<string, JobEvaluation>)
      .filter((e) => e && typeof e.id === 'string' && e.id.length <= 64 && Number.isFinite(e.score) && VERDICTS.includes(e.verdict))
      .slice(0, 5000)
      .map((e) => ({
        id: e.id, score: Math.round(Math.min(100, Math.max(0, e.score * 20))), verdict: e.verdict, reason: cut(e.reason, 2000),
        matches: cutList(e.matches, 8, 200), gaps: cutList(e.gaps, 8, 200), scoredAt: cut(e.evaluatedAt, 40),
      }));
  }
  const drafts = read(LEGACY_KEYS.drafts);
  if (drafts && typeof drafts === 'object') {
    body.drafts = Object.values(drafts as Record<string, SavedDraft>)
      .filter((d) => d && typeof d.key === 'string' && d.key.length >= 1 && d.key.length <= 400 && DRAFT_KINDS.includes(d.kind))
      .map(({ pdf, ...d }) => ({
        ...d, text: cut(d.text, 200_000) ?? '', company: cut(d.company, 300) ?? '', title: cut(d.title, 300) ?? '', jobId: cut(d.jobId, 64),
        changes: cutList(d.changes, 20, 500), savedAt: cut(d.savedAt, 40) ?? '',
        // A PDF goes up only where nothing can render it again: a resume typeset from LaTeX before the JSON drafts.
        ...(pdf && !isJson(d.text) && pdf.length < 1_000_000 ? { pdf } : {}),
      }));
  }
  return body;
}

/**
 * POST /v1/account/import adds only what the account lacks (the account wins on conflicts); then the local copies
 * go. A failure keeps them for the next sign-in.
 */
async function uploadBrowserCopy(id: string): Promise<void> {
  if (!hasBrowserCopy()) return;
  const body = importFromKeys((k) => localStorage.getItem(k));
  if (Object.keys(body).length) await saas().importAccount(body);
  if (userId !== id) return;
  try {
    for (const k of Object.values(LEGACY_KEYS)) localStorage.removeItem(k);
  } catch { /* storage blocked: nothing was kept either */ }
}

/** The extension's saved answers, once per account in this browser (the extension's next version uses the account's). */
export type ExtensionAnswers = Record<string, { question: string; answer: string; updatedAt: string }>;
export const answersImport = (answers: ExtensionAnswers | undefined) =>
  Object.values(answers ?? {}).filter((a) => a?.question && a?.answer)
    .map((a) => ({ question: a.question.slice(0, 300), answer: a.answer.slice(0, 5000), updatedAt: a.updatedAt }));
async function uploadExtensionAnswers(id: string): Promise<void> {
  const key = `careeragent_answers_uploaded:${id}`;
  try { if (localStorage.getItem(key) === '1') return; } catch { return; }
  const ext = await sendExtensionMessage<{ answers?: ExtensionAnswers }>({ action: 'export_data' }, 15_000).catch(() => null);
  if (!ext || userId !== id) return;
  const answers = answersImport(ext.answers);
  try {
    if (answers.length) await saas().importAccount({ answers });
    localStorage.setItem(key, '1');
  } catch (err) {
    console.error('Uploading saved answers failed:', err);
  }
}

// ---------------------------------------------------------------- profile, search defaults, pins

export function getStoredProfile(): CandidateProfile {
  return data.profile ?? DEFAULT_PROFILE;
}
export const getSearchDefaults = (): SearchDefaults => data.filters;
export const getPinsStore = () => data.pins;
/** The signed-in account whose data is held, or null. */
export const accountUserId = () => userId;
export const getEvaluationsStore = () => data.evaluations;
export const getDraftsStore = () => data.drafts;

/** Queues the PUT; it reads the profile when it runs, so writes close together send the newest. */
function sendDetails(keepalive = false): Promise<void> {
  clearTimeout(detailsTimer);
  detailsTimer = undefined;
  return new Promise<void>((resolve, reject) => {
    queue.enqueue('details', async () => {
      try {
        await saas().putProfileDetails({ profile: data.profile ?? DEFAULT_PROFILE, filters: data.filters, pins: data.pins }, { keepalive });
        resolve();
      } catch (err) {
        reject(err);
        throw err;
      }
    });
  });
}
/** One PUT for changes made close together; flushAccount() sends a waiting one now. */
function scheduleDetails() {
  clearTimeout(detailsTimer);
  detailsTimer = setTimeout(() => void sendDetails().catch(() => {}), 400);
  window.dispatchEvent(new Event(SYNC_STATE_EVENT));
}
/** Sends a waiting profile change now; rejects when the account did not take it. */
export const flushAccount = (): Promise<void> => (detailsTimer ? sendDetails() : Promise.resolve());

export function saveStoredProfile(profile: CandidateProfile, keepUpdatedAt = false): void {
  if (!writable()) return;
  const updated = keepUpdatedAt ? profile : { ...profile, updatedAt: new Date().toISOString() };
  data = { ...data, profile: updated };
  scheduleDetails();
  emit(SYNC_EVENT);
  extension({ action: 'save_profile', payload: updated });
}

export function setSearchDefaults(filters: SearchDefaults): void {
  const next = { ...EMPTY_FILTERS, ...filters };
  if (!writable() || same(next, data.filters)) return;
  data = { ...data, filters: next };
  scheduleDetails();
  emit(SYNC_EVENT);
}

export function setPins(pins: string[]): void {
  if (!writable()) return;
  data = { ...data, pins };
  scheduleDetails();
  emit(PINS_EVENT);
}

// ---------------------------------------------------------------- scores and drafts

/** Scores POST /v1/ai/evaluate just stored in the account; this shows them without a reload. */
export function addEvaluations(list: JobEvaluation[]): void {
  if (!writable() || !list.length) return;
  data = { ...data, evaluations: { ...data.evaluations, ...Object.fromEntries(list.map((e) => [e.id, e])) } };
  emit(EVALUATIONS_EVENT);
}

/** Kept per posting and kind, newest DRAFTS_KEEP. The text goes to the account (debounced while editing); a PDF rendered here stays in this tab. */
export function storeDraft(d: SavedDraft): void {
  if (!writable()) return;
  const keep = Object.values({ ...data.drafts, [d.key]: d }).sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(0, DRAFTS_KEEP);
  data = { ...data, drafts: Object.fromEntries(keep.map((x) => [x.key, x])) };
  emit(DRAFTS_EVENT);
  clearTimeout(draftTimers.get(d.key));
  draftTimers.set(d.key, setTimeout(() => sendDraft(d.key, d), 800));
  window.dispatchEvent(new Event(SYNC_STATE_EVENT));
}

function sendDraft(key: string, fallback?: SavedDraft, keepalive = false) {
  clearTimeout(draftTimers.get(key));
  draftTimers.delete(key);
  queue.enqueue(`draft:${key}`, () => {
    const cur = data.drafts[key] ?? fallback;
    if (!cur) return Promise.resolve(); // removed since
    const { pdf, ...rest } = cur;
    // Only a draft with no JSON to render it again from keeps its PDF in the account.
    return saas().putDraft({ ...rest, ...(pdf && !isJson(rest.text) ? { pdf } : {}) }, { keepalive });
  });
}

/** Removes one draft here and from the account. */
export function removeStoredDraft(key: string): void {
  if (!writable() || !data.drafts[key]) return;
  clearTimeout(draftTimers.get(key));
  draftTimers.delete(key); // a save still waiting is dropped with it
  const { [key]: _gone, ...rest } = data.drafts;
  data = { ...data, drafts: rest };
  emit(DRAFTS_EVENT);
  queue.enqueue(`draft:${key}`, () => saas().deleteDraft(key));
}

// ---------------------------------------------------------------- pipeline

export function getStoredApplications(): TrackedApplication[] {
  return data.applications;
}

/** Past this many changed rows, rows the account lacks go up in one import and reach the extension in one message. */
export const BULK_THRESHOLD = 20;
const IMPORT_MAX = 2000;

/** Links in the pipeline are untrusted (an import, the extension): anything but http(s) is dropped. */
const safeApp = (a: TrackedApplication): TrackedApplication => (a.url && !safeHttpUrl(a.url) ? { ...a, url: '' } : a);

/** Saves the list, sending only the entries that changed (and the deletes) to the account and the extension. */
export function saveStoredApplications(input: TrackedApplication[]): void {
  if (!writable()) return;
  const apps = input.map(safeApp);
  const prev = new Map(data.applications.map((a) => [a.id, a]));
  data = { ...data, applications: apps };
  emit(SYNC_EVENT);
  const nextIds = new Set(apps.map((a) => a.id));
  const fresh: TrackedApplication[] = [];
  const edited: TrackedApplication[] = [];
  for (const app of apps) {
    const before = prev.get(app.id);
    if (!before) fresh.push(app);
    else if (!same(before, app)) edited.push(app);
  }
  const deleted = [...prev.keys()].filter((id) => !nextIds.has(id));
  const bulk = fresh.length > 0 && fresh.length + edited.length + deleted.length > BULK_THRESHOLD;
  if (bulk) {
    // The import only adds rows the account lacks (the account wins on conflicts), which is exactly what new rows are.
    for (let i = 0; i < fresh.length; i += IMPORT_MAX) {
      const pipeline = fresh.slice(i, i + IMPORT_MAX);
      queue.enqueue(`bulk:${Date.now()}:${i}`, () => saas().importAccount({ pipeline }));
    }
    // The extension's merge import likewise only adds the rows it lacks.
    extension({ action: 'import_data', payload: { bundle: { format: 'careeragent-export', version: 1, applications: fresh }, mode: 'merge' } });
  }
  for (const app of bulk ? edited : [...fresh, ...edited]) {
    queue.enqueue(`pipeline:${app.id}`, () => saas().putPipelineItem(app));
    extension({ action: 'upsert_application', payload: app });
  }
  for (const id of deleted) {
    queue.enqueue(`pipeline:${id}`, () => saas().deletePipelineItem(id));
    extension({ action: 'delete_application', payload: { id } });
  }
}

/**
 * Sends what is still debounced, now and surviving the page (fetch keepalive). Wired to pagehide and a hidden tab
 * below; browsers cap a keepalive body at 64 KB, so a very large profile may still wait for the next visit.
 */
export function flushPending(): void {
  if (!writable()) return;
  if (detailsTimer) void sendDetails(true).catch(() => {});
  for (const key of [...draftTimers.keys()]) sendDraft(key, undefined, true);
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPending);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPending(); });
  window.addEventListener('online', () => queue.retry());
}

// ---------------------------------------------------------------- the extension

/**
 * The extension still keeps its own profile and pipeline. The account is the source of truth: the extension gets
 * the account's copy, except what it saved or changed since this browser last synced (a posting saved from a job
 * board), which goes into the account. An entry the account no longer has and the extension has not touched since
 * was deleted on another device, so it goes from the extension too. False when the extension does not answer.
 */
export async function hydrateFromExtension(): Promise<boolean> {
  let remote: ExtensionState;
  try {
    remote = await sendExtensionMessage<ExtensionState>({ action: 'get_state' }, 3000);
  } catch {
    return false;
  }
  markExtensionSeen();
  const id = userId;
  if (!id || !writable()) return true;
  // The extension's copy belongs to whoever filled it: another account's profile and pipeline must not flow into this one.
  // Its profile names an email that is not this account's: treat it as empty, so this account's data replaces it instead.
  const theirs = (remote.profile?.email ?? '').trim().toLowerCase();
  if (theirs && accountEmail && theirs !== accountEmail) remote = { ...remote, profile: undefined, applications: [] } as unknown as ExtensionState;
  const key = `careeragent_extension_synced_at:${id}`;
  let since = 0;
  try { since = Number(localStorage.getItem(key)) || 0; } catch { /* storage blocked: as if never synced */ }
  const startedAt = Date.now();

  const rp = remote.profile ?? ({} as Partial<CandidateProfile>);
  const hasRemote = Boolean(rp.updatedAt || rp.firstName || rp.email);
  const mine = data.profile;
  // The first sync in this browser (since 0) only fills what the account lacks; after that, what changed in the extension since wins.
  if (hasRemote && (!mine || (since > 0 && ts(rp.updatedAt) > ts(mine.updatedAt) && ts(rp.updatedAt) > since))) {
    saveStoredProfile({ ...DEFAULT_PROFILE, ...mine, ...rp } as CandidateProfile, true);
  } else if (mine && ts(rp.updatedAt) !== ts(mine.updatedAt)) {
    extension({ action: 'save_profile', payload: mine });
  }

  const local = new Map(data.applications.map((a) => [a.id, a]));
  // Deleted in the extension after this account last changed them: delete here too, and do not push them back.
  const gone = new Set(Object.entries(remote.deleted ?? {}).filter(([k, t]) => local.has(k) && t > ts(local.get(k)!.updatedAt)).map(([k]) => k));
  const remoteIds = new Set<string>();
  const fresh: TrackedApplication[] = []; // saved in the extension since the last sync (not on the first sync: that is history)
  let next = data.applications;
  for (const r of remote.applications ?? []) {
    if (gone.has(r.id)) continue;
    remoteIds.add(r.id);
    const l = local.get(r.id);
    const touched = ts(r.updatedAt) > since;
    if (!l) {
      if (touched) { next = [r, ...next]; if (since > 0) fresh.push(r); }
      else extension({ action: 'delete_application', payload: { id: r.id } });
    } else if (since > 0 && touched && ts(r.updatedAt) > ts(l.updatedAt)) {
      next = next.map((a) => (a.id === r.id ? r : a));
    } else if (ts(r.updatedAt) !== ts(l.updatedAt)) {
      extension({ action: 'upsert_application', payload: l });
    }
  }
  for (const l of data.applications) if (!remoteIds.has(l.id) && !gone.has(l.id)) extension({ action: 'upsert_application', payload: l });
  if (gone.size) next = next.filter((a) => !gone.has(a.id));
  if (next !== data.applications) saveStoredApplications([...next].sort((a, b) => ts(b.appliedDate) - ts(a.appliedDate)));
  trackExtensionApplications(fresh);
  try { localStorage.setItem(key, String(startedAt)); } catch { /* storage blocked */ }
  return true;
}

// ---------------------------------------------------------------- pipeline helpers

export function addTrackedApplications(
  apps: Array<
    Omit<TrackedApplication, 'id' | 'appliedDate' | 'updatedAt' | 'followUpDate'> & {
      appliedDate?: string;
      followUpDate?: string;
      id?: string;
    }
  >
): TrackedApplication[] {
  if (!apps.length) return [];
  const now = new Date();
  const newApps: TrackedApplication[] = apps.map((app, i) => ({
    ...app,
    id: app.id || `app_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}`,
    appliedDate: app.appliedDate || now.toISOString(),
    // A follow-up reminder three days after the application date (an imported old one is then already overdue).
    followUpDate: app.followUpDate || new Date(new Date(app.appliedDate || now.toISOString()).getTime() + 3 * 24 * 60 * 60 * 1000).toISOString(),
    followedUp: false,
    updatedAt: now.toISOString(),
  }));
  saveStoredApplications([...newApps, ...data.applications]);
  return newApps;
}

export function addTrackedApplication(
  app: Omit<TrackedApplication, 'id' | 'appliedDate' | 'updatedAt' | 'followUpDate'> & {
    appliedDate?: string;
    followUpDate?: string;
    /** Use a known id (the posting's id) instead of a generated one. */
    id?: string;
  }
): TrackedApplication {
  return addTrackedApplications([app])[0];
}

const updateApp = (id: string, patch: (a: TrackedApplication) => Partial<TrackedApplication>) =>
  saveStoredApplications(data.applications.map((a) => (a.id === id ? { ...a, ...patch(a), updatedAt: new Date().toISOString() } : a)));

export function updateApplicationStatus(id: string, status: ApplicationStatus): void {
  updateApp(id, () => ({ status }));
}

/** Appends a reply to the log and moves the stage forward when the reply implies it. */
export function logApplicationReply(id: string, reply: Omit<ReplyEntry, 'id'>): void {
  updateApp(id, (a) => ({
    replies: [...(a.replies ?? []), { ...reply, id: crypto.randomUUID() }],
    status: statusAfterReply(a.status, reply.type),
  }));
}

/** Updates an existing reply entry. Moves stage forward if new reply type calls for it, never moves backward. */
export function updateApplicationReply(appId: string, replyId: string, patch: Partial<Omit<ReplyEntry, 'id'>>): void {
  updateApp(appId, (a) => ({
    replies: updateReplyEntry(a.replies, replyId, patch),
    status: patch.type ? statusAfterReply(a.status, patch.type) : a.status,
  }));
}

/** Deletes a single reply entry. Deleting never changes stage. */
export function deleteApplicationReply(appId: string, replyId: string): void {
  updateApp(appId, (a) => ({
    replies: deleteReplyEntry(a.replies, replyId),
  }));
}

export function updateApplicationFollowUp(id: string, followedUp: boolean): void {
  // Marking it followed up pushes the next follow-up out another 4 days.
  updateApp(id, (a) => ({ followedUp, followUpDate: followedUp ? new Date(Date.now() + 4 * 24 * 60 * 60 * 1000).toISOString() : a.followUpDate }));
}

export function snoozeApplicationFollowUp(id: string, days: number): void {
  updateApp(id, () => ({ followUpDate: new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString(), followedUp: false }));
}

/** Sets the follow-up to a chosen day (YYYY-MM-DD from a date input, noon local so no timezone shifts the day). */
export function setApplicationFollowUpDate(id: string, ymd: string): void {
  const d = new Date(`${ymd}T12:00:00`);
  if (!ymd || isNaN(d.getTime())) return;
  updateApp(id, () => ({ followUpDate: d.toISOString(), followedUp: false }));
}

export function deleteTrackedApplication(id: string): void {
  saveStoredApplications(data.applications.filter((a) => a.id !== id));
}
