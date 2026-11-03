import { getDraftsStore, removeStoredDraft, storeDraft, useDraftsStore } from './profileStorage';
import type { MaterialKind } from './extensionBridge';

/** Generated drafts, kept in the account per posting and kind so reopening a job shows what was already made. Last 24 kept. */
export interface SavedDraft {
  key: string;
  jobId?: string;
  company: string;
  title: string;
  kind: MaterialKind;
  text: string;
  /** A PDF rendered in this tab, or the one a draft from before the JSON resumes was typeset to. */
  pdf?: string | null;
  changes?: string[];
  /** A tailored resume's base: a stored resume's id, or 'profile'. */
  baseId?: string;
  savedAt: string;
}

export function draftKey(kind: MaterialKind, jobId: string | undefined, company: string, title: string): string {
  return `${kind}:${jobId || `${company.trim().toLowerCase()}|${title.trim().toLowerCase()}`}`;
}

/** The account's drafts (GET /v1/drafts), read from the account store (src/lib/profileStorage.ts). */
export const getDraft = (key: string): SavedDraft | null => getDraftsStore()[key] ?? null;
export const saveDraft = (d: SavedDraft) => storeDraft(d);
export const deleteDraft = removeStoredDraft;
export const useDrafts = (): Record<string, SavedDraft> => useDraftsStore();
