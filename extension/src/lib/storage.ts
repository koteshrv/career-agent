import {
  CandidateProfile,
  TrackedApplication,
  ExtensionSettings,
  ApplicationStatus,
  SavedAnswer,
  StoredResume,
  ResumeMeta,
  Connection,
} from '../types';
import { normalizeQuestion, bankKeyFor } from './answers';
import { canonicalKey, isBankKey } from './autofill/canonical';
import { sanitizeModeConfig, type ModeConfig } from './mode';
export { normalizeQuestion, findSavedAnswer } from './answers';

export const DEFAULT_PROFILE: CandidateProfile = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  location: '',
  linkedinUrl: '',
  githubUrl: '',
  portfolioUrl: '',
  workAuthorization: '',
  requiresSponsorship: false,
  gender: 'Prefer not to say',
  veteranStatus: 'No',
  disabilityStatus: 'No',
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  autoTrackOnAutofill: true,
  autoTrackOnSubmit: true,
  notificationsEnabled: true,
  followUpDays: 3,
  shareAnonymousStats: true,
  statsNoticeSeen: true,
};

const KEYS = {
  settings: 'careeragent_settings',
  profile: 'careeragent_profile',
  applications: 'careeragent_applications',
  deletedApplications: 'careeragent_deleted_applications',
  theme: 'careeragent_theme',
  answers: 'careeragent_answers',
  resume: 'careeragent_resume',
  resumes: 'careeragent_resumes',
  /** The account resume (API id) autofill attaches when no extension PDF is chosen; null means the account's primary. */
  accountResume: 'careeragent_account_resume',
  connection: 'careeragent_connection',
  /** Active mode (cloud | local | byok) and its server URL/token or provider key. Like the connection: never exported, never bridged. */
  mode: 'careeragent_mode',
  /** Retired: 1.1 stored a pasted AI key here; migrate() deletes it. */
  byok: 'careeragent_byok',
  labelKeys: 'careeragent_label_keys',
} as const;
const LEGACY_SYNCED_PROFILE_KEY = 'careeragent_synced_profile';

// Polyfill-safe storage getter
function getStorageAPI(): chrome.storage.StorageArea | null {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    return chrome.storage.local;
  }
  const anyGlobal = globalThis as any;
  if (typeof anyGlobal.browser !== 'undefined' && anyGlobal.browser.storage && anyGlobal.browser.storage.local) {
    return anyGlobal.browser.storage.local;
  }
  return null;
}

const memoryStore = new Map<string, any>();

async function getStorageItem<T>(key: string, defaultValue: T): Promise<T> {
  const storage = getStorageAPI();
  if (!storage) {
    return memoryStore.has(key) ? (memoryStore.get(key) as T) : defaultValue;
  }

  return new Promise((resolve) => {
    storage.get([key], (result) => {
      if (chrome.runtime?.lastError) {
        console.warn(`[CareerAgent Storage] Error reading ${key}:`, chrome.runtime.lastError);
        resolve(defaultValue);
      } else if (result && result[key] !== undefined) {
        resolve(result[key] as T);
      } else {
        resolve(defaultValue);
      }
    });
  });
}

async function setStorageItem<T>(key: string, value: T): Promise<void> {
  const storage = getStorageAPI();
  if (!storage) {
    memoryStore.set(key, value);
    return;
  }

  return new Promise((resolve, reject) => {
    storage.set({ [key]: value }, () => {
      if (chrome.runtime?.lastError) {
        console.error(`[CareerAgent Storage] Error writing ${key}:`, chrome.runtime.lastError);
        reject(chrome.runtime.lastError);
      } else {
        resolve();
      }
    });
  });
}

// ==========================================
// Settings Storage
// ==========================================
export async function getSettings(): Promise<ExtensionSettings> {
  const stored = await getStorageItem<Record<string, unknown>>(KEYS.settings, {});
  // Pre-1.0 builds kept a BYOK provider key here; it is never read, exported or written back.
  const { aiProvider: _p, aiApiKey: _k, aiModel: _m, aiModels: _ms, ...rest } = stored;
  void [_p, _k, _m, _ms];
  const merged = { ...DEFAULT_SETTINGS, ...(rest as Partial<ExtensionSettings>) };
  // Installs from before stats were on by default: on until they acknowledge the notice in Settings (which saves their choice).
  if (Object.keys(rest).length && rest.statsNoticeSeen !== true) return { ...merged, shareAnonymousStats: true, statsNoticeSeen: false };
  return merged;
}

// ==========================================
// Backend connection (token lives here, not in settings, so exports and the bridge never carry it)
// ==========================================
export async function getConnection(): Promise<Connection> {
  const c = await getStorageItem<Connection>(KEYS.connection, { mode: 'none' });
  // Pre-1.0 builds could store a self-hosted login; there is only the hosted account now.
  return c?.mode === 'hosted' ? c : c?.manual === true ? { mode: 'none', manual: true } : { mode: 'none' };
}

export async function saveConnection(c: Connection): Promise<void> {
  await setStorageItem(KEYS.connection, c);
}

/** Mode, local server token and provider key (src/lib/mode.ts). Its own storage key, so exports and the dashboard bridge never carry it. */
export async function getModeConfig(): Promise<ModeConfig> {
  return sanitizeModeConfig(await getStorageItem<unknown>(KEYS.mode, null));
}

export async function saveModeConfig(c: ModeConfig): Promise<void> {
  await setStorageItem(KEYS.mode, sanitizeModeConfig(c));
}

export interface ExportBundle {
  format: 'careeragent-export';
  version: 1;
  exportedAt: string;
  profile: CandidateProfile;
  applications: TrackedApplication[];
  answers: Record<string, SavedAnswer>;
  resumes: StoredResume[];
  /** The backend connection (and its token) is never exported. */
  settings: ExtensionSettings;
}

export async function exportAll(): Promise<ExportBundle> {
  const [profile, applications, answers, resumes, settings] = await Promise.all([getProfile(), getApplications(), getAnswers(), listResumes(), getSettings()]);
  return { format: 'careeragent-export', version: 1, exportedAt: new Date().toISOString(), profile, applications, answers, resumes, settings };
}

/** Replace mode overwrites each section the bundle carries; merge mode keeps local records and adds the bundle's. */
export async function importAll(bundle: ExportBundle, mode: 'replace' | 'merge'): Promise<{ applications: number; resumes: number; answers: number }> {
  if (bundle?.format !== 'careeragent-export') throw new Error('Not a CareerAgent export file.');
  if (bundle.profile) {
    const current = await getProfile();
    await saveProfile(mode === 'replace' ? bundle.profile : { ...current, ...bundle.profile });
  }
  let applications = 0;
  if (Array.isArray(bundle.applications)) {
    const incoming = bundle.applications;
    if (mode === 'replace') await saveApplications(incoming);
    else {
      const current = await getApplications();
      const ids = new Set(current.map((a) => a.id));
      await saveApplications([...current, ...incoming.filter((a) => !ids.has(a.id))]);
    }
    applications = incoming.length;
  }
  let answers = 0;
  if (bundle.answers && typeof bundle.answers === 'object') {
    const current = mode === 'replace' ? {} : await getAnswers();
    await setStorageItem(KEYS.answers, { ...current, ...bundle.answers });
    answers = Object.keys(bundle.answers).length;
  }
  let resumes = 0;
  if (Array.isArray(bundle.resumes)) {
    const current = mode === 'replace' ? [] : await listResumes();
    const ids = new Set(current.map((r) => r.id));
    const merged = [...bundle.resumes.filter((r) => !ids.has(r.id)), ...current];
    await setStorageItem(KEYS.resumes, merged);
    await setStorageItem(KEYS.resume, merged.find((r) => r.forUploads && (r.kind ?? 'pdf') === 'pdf') ?? null);
    resumes = bundle.resumes.length;
  }
  if (bundle.settings) {
    const current = await getSettings();
    // Only the user's own toggle turns on stats sharing; getSettings drops any legacy key fields a file carries.
    await saveSettings({ ...current, ...bundle.settings, shareAnonymousStats: current.shareAnonymousStats });
  }
  return { applications, resumes, answers };
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await setStorageItem(KEYS.settings, settings);
}

// ==========================================
// Candidate Profile Storage (single source of truth; the web dashboard syncs through the bridge)
// ==========================================
export async function getProfile(): Promise<CandidateProfile> {
  const profile = await getStorageItem<CandidateProfile>(KEYS.profile, DEFAULT_PROFILE);
  return { ...DEFAULT_PROFILE, ...profile };
}

export async function saveProfile(profile: CandidateProfile): Promise<void> {
  await setStorageItem(KEYS.profile, { ...profile, updatedAt: profile.updatedAt ?? new Date().toISOString() });
}

// ==========================================
// Tracked Applications Storage
// ==========================================
export function calculateFollowUpDate(days: number = 3): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

export async function getApplications(): Promise<TrackedApplication[]> {
  return await getStorageItem<TrackedApplication[]>(KEYS.applications, []);
}

export async function saveApplications(applications: TrackedApplication[]): Promise<void> {
  await setStorageItem(KEYS.applications, applications);
}

const newId = () => `app_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

function sameJob(a: TrackedApplication, b: { url?: string; company: string; title: string }): boolean {
  return (
    (!!b.url && a.url === b.url) ||
    (a.company.toLowerCase() === b.company.toLowerCase() && a.title.toLowerCase() === b.title.toLowerCase())
  );
}

export async function addApplication(appData: {
  title: string;
  company: string;
  location?: string;
  url?: string;
  atsProvider?: string;
  status?: ApplicationStatus;
  notes?: string;
  followUpDays?: number;
}): Promise<TrackedApplication> {
  const apps = await getApplications();
  const now = new Date().toISOString();
  const existing = apps.find((a) => sameJob(a, appData));

  const app: TrackedApplication = {
    id: existing?.id ?? newId(),
    title: appData.title || 'Untitled Role',
    company: appData.company || 'Unknown Company',
    location: appData.location || 'Remote',
    url: appData.url || '',
    atsProvider: appData.atsProvider || 'generic',
    status: appData.status || 'APPLIED',
    appliedDate: existing?.appliedDate ?? now,
    followUpDate: calculateFollowUpDate(appData.followUpDays ?? 3),
    notes: appData.notes || existing?.notes || '',
    updatedAt: now,
  };

  await upsertApplication(app);
  return app;
}

/** Inserts or replaces by id. A record with a different id but the same job URL is replaced too, so both stores converge on one record. */
export async function upsertApplication(app: TrackedApplication): Promise<void> {
  const apps = await getApplications();
  const idx = apps.findIndex((a) => a.id === app.id || (!!app.url && a.url === app.url));
  if (idx >= 0) apps[idx] = app;
  else apps.unshift(app);
  await saveApplications(apps);
}

export async function updateApplicationStatus(id: string, status: ApplicationStatus): Promise<void> {
  const apps = await getApplications();
  const now = new Date().toISOString();
  await saveApplications(apps.map((app) => (app.id === id ? { ...app, status, updatedAt: now } : app)));
}

/** id -> when it was deleted here. The dashboard reads this to drop the same job from the account (30 days, then forgotten). */
export async function getDeletedApplications(): Promise<Record<string, number>> {
  const all = await getStorageItem<Record<string, number>>(KEYS.deletedApplications, {});
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  return Object.fromEntries(Object.entries(all).filter(([, t]) => t > cutoff));
}

export async function deleteApplication(id: string): Promise<void> {
  const apps = await getApplications();
  await saveApplications(apps.filter((app) => app.id !== id));
  await setStorageItem(KEYS.deletedApplications, { ...(await getDeletedApplications()), [id]: Date.now() });
}

export async function clearApplications(): Promise<void> {
  await saveApplications([]);
}

/** One-time upgrade of records written by v1.0 (jobTitle/jobUrl/appliedAt/REJECTED) and removal of the fake "synced profile". */
export async function migrateLegacyData(): Promise<void> {
  const raw = await getStorageItem<any[]>(KEYS.applications, []);
  if (raw.some((a) => a && typeof a === 'object' && 'jobTitle' in a)) {
    const now = new Date().toISOString();
    await saveApplications(
      raw.map((a) =>
        'jobTitle' in a
          ? ({
              id: a.id,
              title: a.jobTitle,
              company: a.company,
              location: a.location,
              url: a.jobUrl || '',
              atsProvider: a.atsType,
              status: a.status === 'REJECTED' ? 'ARCHIVED' : a.status,
              appliedDate: a.appliedAt || now,
              followUpDate: a.followUpDate,
              notes: a.notes,
              updatedAt: a.appliedAt || now,
            } satisfies TrackedApplication)
          : a
      )
    );
  }
  getStorageAPI()?.remove([LEGACY_SYNCED_PROFILE_KEY, KEYS.byok], () => void chrome.runtime?.lastError);
  // Rewrites settings without the retired BYOK fields, so an old provider key does not linger on disk.
  await saveSettings(await getSettings());
}

// ==========================================
// Saved answers (question → approved answer)
// ==========================================
export async function getAnswers(): Promise<Record<string, SavedAnswer>> {
  return await getStorageItem<Record<string, SavedAnswer>>(KEYS.answers, {});
}

/** Saves one answer, under its canonical key when the bank reuses it by key, else under the exact question. */
export async function saveAnswer(question: string, answer: string, key: string | null = canonicalKey(question)): Promise<void> {
  await saveAnswers([{ question, answer, key }]);
}

/** Saves several answers at once (what the user entered on a form, at submit). */
export async function saveAnswers(items: Array<{ question: string; answer: string; key?: string | null }>): Promise<void> {
  const all = await getAnswers();
  const now = new Date().toISOString();
  let changed = false;
  for (const { question, answer, key = canonicalKey(question) } of items) {
    const recordKey = bankKeyFor(question, key ?? null);
    if (!recordKey || recordKey === 'key:' || !answer.trim()) continue;
    if (all[recordKey]?.answer === answer.trim().slice(0, 5000)) continue;
    all[recordKey] = { question: question.trim().slice(0, 300), answer: answer.trim().slice(0, 5000), updatedAt: now, ...(key && isBankKey(key) ? { key } : {}) };
    changed = true;
  }
  if (!changed) return;
  // ponytail: cap at 300 answers, oldest dropped; a UI to manage them can come later
  const entries = Object.entries(all).sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt)).slice(0, 300);
  await setStorageItem(KEYS.answers, Object.fromEntries(entries));
}

/** Canonical keys the AI mapping named for labels no rule knew ("" = AI found none), by normalized label. */
export async function getLabelKeys(): Promise<Record<string, string>> {
  return await getStorageItem<Record<string, string>>(KEYS.labelKeys, {});
}

export async function saveLabelKeys(add: Record<string, string>): Promise<void> {
  if (!Object.keys(add).length) return;
  // ponytail: unbounded but tiny (label → key); prune when it ever matters
  await setStorageItem(KEYS.labelKeys, { ...(await getLabelKeys()), ...add });
}

export async function deleteAnswer(question: string): Promise<void> {
  const all = await getAnswers();
  delete all[bankKeyFor(question)];
  delete all[normalizeQuestion(question)];
  await setStorageItem(KEYS.answers, all);
}

// ==========================================
// Resumes. Several can be stored (PDF for uploads, .tex/.md/.txt as drafting bases); KEYS.resume mirrors the one
// PDF flagged for uploads so autofill and the popup keep reading a single file.
function resumeMeta(r: StoredResume): ResumeMeta {
  return { id: r.id ?? 'legacy', name: r.name, kind: r.kind ?? 'pdf', size: r.size, updatedAt: r.updatedAt, forUploads: Boolean(r.forUploads) };
}

export async function listResumes(): Promise<StoredResume[]> {
  const list = await getStorageItem<StoredResume[]>(KEYS.resumes, []);
  if (list.length > 0) return list;
  const legacy = await getStorageItem<StoredResume | null>(KEYS.resume, null);
  if (!legacy) return [];
  const migrated: StoredResume = { ...legacy, id: 'legacy', kind: 'pdf', forUploads: true };
  await setStorageItem(KEYS.resumes, [migrated]);
  return [migrated];
}

export async function listResumeMetas(): Promise<ResumeMeta[]> {
  return (await listResumes()).map(resumeMeta);
}

async function writeResumes(list: StoredResume[]): Promise<ResumeMeta[]> {
  await setStorageItem(KEYS.resumes, list);
  await setStorageItem(KEYS.resume, list.find((r) => r.forUploads && (r.kind ?? 'pdf') === 'pdf') ?? null);
  return list.map(resumeMeta);
}

export async function addResume(resume: StoredResume): Promise<ResumeMeta[]> {
  const id = resume.id ?? `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; // two saves in one ms must not collide
  const kind = resume.kind ?? 'pdf';
  const others = (await listResumes()).filter((r) => r.id !== id);
  const forUploads = kind === 'pdf' && (resume.forUploads || !others.some((r) => r.forUploads));
  if (forUploads) for (const r of others) r.forUploads = false;
  return writeResumes([{ ...resume, id, kind, forUploads }, ...others]);
}

export async function removeResume(id: string): Promise<ResumeMeta[]> {
  return writeResumes((await listResumes()).filter((r) => r.id !== id));
}

export async function setUploadResume(id: string): Promise<ResumeMeta[]> {
  const list = await listResumes();
  if (!list.some((r) => r.id === id && (r.kind ?? 'pdf') === 'pdf')) throw new Error('Only a PDF can be attached to applications.');
  for (const r of list) r.forUploads = r.id === id;
  return writeResumes(list);
}

/** Attach an account resume instead: no extension PDF is flagged, and autofill downloads this one (null: the primary). */
export async function chooseAccountResume(id: string | null): Promise<void> {
  const list = await listResumes();
  for (const r of list) r.forUploads = false;
  await writeResumes(list);
  await setStorageItem(KEYS.accountResume, id);
}

/** Attach this extension PDF. */
export async function chooseExtensionResume(id: string): Promise<void> {
  await setUploadResume(id);
  await setStorageItem(KEYS.accountResume, null);
}

export async function getAccountResumeId(): Promise<string | null> {
  return await getStorageItem<string | null>(KEYS.accountResume, null);
}

/** The PDF autofill attaches. */
export async function getResume(): Promise<StoredResume | null> {
  return await getStorageItem<StoredResume | null>(KEYS.resume, null);
}

/** Replace (or clear) the upload PDF. Kept for the popup and the save_resume bridge action. */
export async function saveResume(resume: StoredResume | null): Promise<void> {
  if (!resume) {
    const current = await getResume();
    if (current?.id) await removeResume(current.id);
    else await setStorageItem(KEYS.resume, null);
    return;
  }
  // The same draft sent again replaces its earlier copy instead of piling up.
  const same = (await listResumes()).find((r) => r.name === resume.name && (r.kind ?? 'pdf') === 'pdf');
  await addResume({ ...resume, id: resume.id ?? same?.id, kind: 'pdf', forUploads: true });
  await setStorageItem(KEYS.accountResume, null);
}
// ==========================================
// Theme Storage
// ==========================================
/** Stored preference, or null to follow the system. */
export async function getTheme(): Promise<'light' | 'dark' | null> {
  return await getStorageItem<'light' | 'dark' | null>(KEYS.theme, null);
}

export async function saveTheme(theme: 'light' | 'dark'): Promise<void> {
  await setStorageItem(KEYS.theme, theme);
}
