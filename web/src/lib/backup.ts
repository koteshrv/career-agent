import { sendExtensionMessage } from './extensionBridge';
import { answersImport, cleanPipeline, hydrateFromExtension, importFromKeys, refreshAccount, type ExtensionAnswers } from './profileStorage';
import { saas } from './saas/client';
import { DEFAULT_PROFILE, type CandidateProfile } from '../types/profile';
import type { TrackedApplication } from '../types/tracker';

/**
 * Personal data lives in the account, so the export is the account's own (GET /v1/account/export). A backup file
 * made before that (careeragent-backup: the extension's data plus this browser's) can still be restored: its profile,
 * pipeline, scores, drafts and saved answers go into the account, which adds only what it lacks; its resumes and
 * extension settings go back to the extension; its display preferences to this browser.
 */
const UI_KEYS = ['careeragent-theme', 'careeragent-palette', 'careeragent_onboarded', 'careeragent_telemetry'];

export interface Backup {
  format: 'careeragent-backup';
  version: 1;
  exportedAt: string;
  extension: unknown | null;
  web: Record<string, string>;
}

type ExtensionBundle = { profile?: Partial<CandidateProfile>; applications?: TrackedApplication[]; resumes?: Array<{ kind?: string }>; answers?: ExtensionAnswers } | null;

export async function downloadAccountExport(): Promise<void> {
  const blob = await saas().exportAccount();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `careeragent-export-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** What a backup holds, for the confirmation dialog. */
export function describeBackup(b: Backup): string {
  const parts: string[] = [];
  const ext = b.extension as ExtensionBundle;
  if (ext) {
    if (ext.profile?.firstName) parts.push('profile');
    if (Array.isArray(ext.applications)) parts.push(`${ext.applications.length} pipeline`);
    if (Array.isArray(ext.resumes)) {
      const pdf = ext.resumes.filter((r) => (r.kind ?? 'pdf') === 'pdf').length;
      parts.push(`${ext.resumes.length} resumes (${pdf} PDF, ${ext.resumes.length - pdf} text/LaTeX)`);
    }
    if (ext.answers) parts.push(`${Object.keys(ext.answers).length} saved answers`);
  } else {
    parts.push('no extension data');
  }
  for (const [key, label] of [['careeragent_drafts', 'drafts'], ['careeragent_evaluations', 'evaluations']] as const) {
    try {
      const n = Object.keys(JSON.parse(b.web[key] || '{}')).length;
      if (n) parts.push(`${n} ${label}`);
    } catch { /* not in this file */ }
  }
  return parts.join(', ');
}

export function parseBackup(text: string): Backup {
  const b = JSON.parse(text) as Backup;
  if (b?.format !== 'careeragent-backup' || typeof b.web !== 'object') throw new Error('Not a CareerAgent backup file.');
  return b;
}

export async function restoreBackup(b: Backup): Promise<string> {
  const ext = b.extension as ExtensionBundle;
  const body = importFromKeys((k) => b.web[k]);
  // The old backups took the profile and pipeline from the extension.
  if (ext?.profile && !b.web.careeragent_candidate_profile) {
    body.details = { filters: { roles: '', keywords: '', excludes: '', location: '' }, pins: [], ...body.details, profile: { ...DEFAULT_PROFILE, ...ext.profile } };
  }
  if (Array.isArray(ext?.applications)) {
    const ids = new Set((body.pipeline ?? []).map((a) => a.id));
    body.pipeline = [...(body.pipeline ?? []), ...cleanPipeline(ext.applications.filter((a) => !ids.has(a.id)))];
  }
  const answers = answersImport(ext?.answers);
  if (answers.length) body.answers = answers;
  const added = await saas().importAccount(body);
  if (ext) await sendExtensionMessage({ action: 'import_data', payload: { bundle: ext, mode: 'merge' } }, 30_000).catch(() => undefined);
  for (const k of UI_KEYS) if (typeof b.web[k] === 'string') localStorage.setItem(k, b.web[k]);
  await refreshAccount();
  await hydrateFromExtension();
  const n = (k: string) => Number(added[k] ?? 0);
  return [
    added.details ? 'your profile' : '',
    n('pipeline') ? `${n('pipeline')} pipeline entries` : '',
    n('scores') ? `${n('scores')} scores` : '',
    n('drafts') ? `${n('drafts')} drafts` : '',
    n('answers') ? `${n('answers')} saved answers` : '',
  ].filter(Boolean).join(', ') || 'nothing new: your account already had all of it';
}
