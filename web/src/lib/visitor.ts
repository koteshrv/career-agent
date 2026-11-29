/**
 * Checks whether the visitor has requested Do Not Track.
 * Returns true if navigator.doNotTrack === '1' (or msDoNotTrack === '1' or window.doNotTrack === '1').
 */
export function isDoNotTrack(): boolean {
  // A self-hosted install sends no analytics, no error reports and no visitor id: it behaves as Do Not Track. (`?.`: node tests have no import.meta.env.)
  if (import.meta.env?.VITE_APP_MODE === 'selfhosted') return true;
  if (typeof navigator !== 'undefined') {
    if (navigator.doNotTrack === '1' || (navigator as unknown as { msDoNotTrack?: string }).msDoNotTrack === '1') {
      return true;
    }
  }
  if (typeof window !== 'undefined' && (window as unknown as { doNotTrack?: string }).doNotTrack === '1') {
    return true;
  }
  return false;
}

const STORAGE_KEY = 'ca_vid';

/**
 * Returns a persistent anonymous visitor UUID stored in localStorage (`ca_vid`).
 * Created on first call. Returns null if:
 * - Do Not Track is enabled
 * - localStorage is unavailable or throws (private mode, blocked storage)
 * - crypto.randomUUID is unavailable
 */
export function getVisitorId(): string | null {
  if (isDoNotTrack()) {
    return null;
  }

  try {
    if (typeof localStorage === 'undefined') {
      return null;
    }

    const existing = localStorage.getItem(STORAGE_KEY);
    if (existing) {
      return existing;
    }

    if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
      return null;
    }

    const newId = crypto.randomUUID();
    localStorage.setItem(STORAGE_KEY, newId);
    return newId;
  } catch {
    return null;
  }
}
