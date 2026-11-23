import { useSyncExternalStore } from 'react';

/**
 * LinkedIn connection notes. The API's linkedin_note kind is not in MaterialKind (synced with the extension), so these
 * stay in this browser only (last 24) and are listed in My documents next to the synced drafts.
 */
export interface LinkedinNote {
  key: string;
  jobId?: string;
  company: string;
  title: string;
  kind: 'linkedin_note';
  text: string;
  savedAt: string;
}

const KEY = 'careeragent_linkedin_notes';
const EVENT = 'careeragent:linkedin-notes';
const EMPTY: Record<string, LinkedinNote> = {};

let raw: string | null | undefined;
let cache = EMPTY;
const read = (): Record<string, LinkedinNote> => {
  try {
    const s = localStorage.getItem(KEY);
    if (s !== raw) { raw = s; cache = s ? JSON.parse(s) : EMPTY; }
  } catch { cache = EMPTY; }
  return cache;
};
const write = (m: Record<string, LinkedinNote>) => {
  const newest = Object.values(m).sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(0, 24);
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest.map((n) => [n.key, n])))); } catch { /* storage blocked: the note stays on screen only */ }
  window.dispatchEvent(new Event(EVENT));
};

export const getNote = (key: string) => read()[key] ?? null;
export const saveNote = (n: LinkedinNote) => write({ ...read(), [n.key]: n });
export const deleteNote = (key: string) => { const { [key]: _gone, ...rest } = read(); write(rest); };
export const useNotes = () =>
  useSyncExternalStore((cb) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); }, read);
