import { useCallback, useSyncExternalStore } from 'react';

/** Self-host: jobs the user hid from their lists. Kept in this browser only (nothing leaves the install). */
const KEY = 'careeragent_hidden_jobs';
const MAX = 2000; // newest kept, so the stored list cannot grow without bound

const read = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
};
let ids = read();
const listeners = new Set<() => void>();

export function hideJob(id: string) {
  if (ids.includes(id)) return;
  ids = [...ids, id].slice(-MAX);
  try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* private mode */ }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The hidden ids as a stable Set (a new one only when the list changed). */
let cached: Set<string> | null = null, cachedFor: string[] | null = null;
const snapshot = () => (cachedFor === ids && cached ? cached : (cachedFor = ids, (cached = new Set(ids))));

export function useHiddenJobs() {
  const hidden = useSyncExternalStore(subscribe, snapshot);
  return { hidden, hide: useCallback((id: string) => hideJob(id), []) };
}
