/** Auto-refresh setting for the admin header: Off or every 5/10/30 s, remembered in localStorage (which may be blocked). */
export const REFRESH_CHOICES = [0, 5, 10, 30] as const;
const KEY = 'admin_refresh_s';
const DEFAULT_S = 30;

export function readRefresh(): number {
  try {
    const v = localStorage.getItem(KEY);
    if (v !== null && (REFRESH_CHOICES as readonly number[]).includes(Number(v))) return Number(v);
  } catch { /* storage blocked: default */ }
  return DEFAULT_S;
}

export function saveRefresh(s: number): void {
  try { localStorage.setItem(KEY, String(s)); } catch { /* private mode */ }
}

/** "updated hh:mm:ss" (24 h), or "-" before the first load. */
export const hms = (d: Date | null) => (d ? d.toLocaleTimeString([], { hour12: false }) : '-');
