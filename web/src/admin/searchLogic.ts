import type { AdminMeili } from './api';

/** Search sync health for the admin Search tab. Lag under 5 min is healthy, under 6 h catching up, beyond that behind. */
export type SearchStatus = 'Healthy' | 'Catching up' | 'Behind' | 'Down';
export const HEALTHY_LAG_S = 5 * 60;
export const BEHIND_LAG_S = 6 * 3600;

export function searchStatus(m: Pick<AdminMeili, 'enabled' | 'lag_seconds' | 'last_error'>): SearchStatus {
  if (!m.enabled || m.last_error) return 'Down';
  if (m.lag_seconds == null) return 'Behind'; // no sync recorded yet: nothing to call healthy
  if (m.lag_seconds < HEALTHY_LAG_S) return 'Healthy';
  return m.lag_seconds < BEHIND_LAG_S ? 'Catching up' : 'Behind';
}

/** 3725 -> "1h 2m", 95 -> "1m 35s", 42 -> "42s"; null -> "-". */
export function formatLag(sec: number | null | undefined): string {
  if (sec == null) return '-';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}

/** Signed count: "+12", "-3", "0"; null -> "-". */
export const formatDrift = (n: number | null | undefined) => (n == null ? '-' : `${n > 0 ? '+' : ''}${n.toLocaleString()}`);

/** Run duration from its start and finish times; still running or unparseable -> "-". */
export function runDuration(start: string, end: string | null): string {
  if (!end) return '-';
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return '-';
  return ms < 1000 ? '<1s' : formatLag(ms / 1000);
}
