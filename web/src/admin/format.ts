export const errText = (e: unknown): string => {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object') {
    const obj = e as Record<string, unknown>;
    if (typeof obj.error === 'string') return obj.error;
    if (typeof obj.message === 'string') return obj.message;
    try { return JSON.stringify(e); } catch { return 'Something went wrong.'; }
  }
  return 'Something went wrong.';
};

export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '-';

/** "3h ago" style, for scanning; the exact time is the tooltip. */
export function ago(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const units: [number, string][] = [[60, 'm'], [3600, 'h'], [86400, 'd']];
  if (s < 86400 * 30) {
    const [d, u] = s < 3600 ? units[0] : s < 86400 ? units[1] : units[2];
    return `${Math.floor(s / d)}${u} ago`;
  }
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export const num = (n: number | null | undefined) => (n == null ? '-' : n.toLocaleString());
