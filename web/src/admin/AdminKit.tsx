import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../lib/saas/client';

export const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong.');
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '-');
/** "3h ago" style, for scanning; the exact time is the tooltip. */
export function ago(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const units: [number, string][] = [[60, 'm'], [3600, 'h'], [86400, 'd']];
  if (s < 86400 * 30) { const [d, u] = s < 3600 ? units[0] : s < 86400 ? units[1] : units[2]; return `${Math.floor(s / d)}${u} ago`; }
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}
export const Time = ({ at }: { at: string }) => <time dateTime={at} title={when(at)} className="tabular-nums">{ago(at)}</time>;
export const num = (n: number | null | undefined) => (n == null ? '-' : n.toLocaleString());

/** Loads on mount and on reload(); keeps the last data while reloading. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async () => {
    setBusy(true);
    setError(null);
    try { setData(await fn()); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, busy, reload };
}

export const Err = ({ children }: { children?: string | null }) => (children ? <p role="alert" className="my-3 text-sm text-destructive">{children}</p> : null);

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-md border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums text-foreground">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{sub}</p>}
    </div>
  );
}

/** A dense table that scrolls sideways inside its own box on a phone. */
export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full min-w-max text-left text-sm">
        <thead className="bg-muted text-xs text-muted-foreground">
          <tr>{head.map((h) => <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}
export const Td = ({ children, className = '' }: { children?: ReactNode; className?: string }) => <td className={`whitespace-nowrap px-3 py-1.5 ${className}`}>{children}</td>;

export function Pill({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ok' | 'warn' | 'bad' }) {
  const t = { muted: 'bg-muted text-muted-foreground', ok: 'bg-primary/10 text-primary-text', warn: 'bg-muted text-foreground', bad: 'bg-destructive/10 text-destructive' }[tone];
  return <span className={`inline-flex rounded-xs px-1.5 py-0.5 text-xs font-medium ${t}`}>{children}</span>;
}
