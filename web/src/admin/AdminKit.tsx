import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ago, errText, when } from './format';
export { ago, errText, num, when } from './format';

export const Time = ({ at }: { at: string }) => <time dateTime={at} title={when(at)} className="tabular-nums">{ago(at)}</time>;

/** Auto-refresh: `tick` bumps on the header's interval (never while the tab is hidden); `touch()` stamps "updated hh:mm:ss", `touch(false)` flags a failed refresh. */
export const RefreshCtx = createContext<{ tick: number; touch: (ok?: boolean) => void }>({ tick: 0, touch: () => {} });

/** Runs `fn` on every auto-refresh tick (not on mount). Keep `fn` quiet: update data in place, never clear it. */
export function useOnTick(fn: () => void) {
  const { tick } = useContext(RefreshCtx);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => { if (tick > 0) ref.current(); }, [tick]);
}

/**
 * Loads on mount and on reload(); keeps the last data while reloading, so an auto-refresh tick never resets scroll or filters.
 * Only the newest call may set state (a slow answer for old filters never overwrites a newer one), a tick is skipped while a load
 * is still running (no pile-up on a slow endpoint), and a failed tick keeps the data on screen and flags the header instead.
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const { touch } = useContext(RefreshCtx);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const seq = useRef(0);
  const running = useRef(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async (quiet: boolean) => {
    const n = ++seq.current;
    running.current = true;
    setBusy(true);
    if (!quiet) setError(null);
    try {
      const d = await fn();
      if (n === seq.current) { setData(d); setError(null); touch(); }
    } catch (e) {
      if (n === seq.current) { if (quiet) touch(false); else setError(errText(e)); }
    } finally {
      if (n === seq.current) { running.current = false; setBusy(false); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void load(false); }, [load]);
  useOnTick(() => { if (!running.current) void load(true); });
  const reload = useCallback(() => load(false), [load]);
  return { data, error, busy, reload };
}

export const Err = ({ children }: { children?: ReactNode }) => {
  if (!children) return null;
  const content = typeof children === 'object' && children !== null && !('$$typeof' in (children as unknown as Record<string, unknown>))
    ? errText(children)
    : children;
  return <p role="alert" className="my-3 text-sm text-destructive">{content}</p>;
};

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
export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full min-w-max text-left text-sm">
        <thead className="bg-muted text-xs text-muted-foreground">
          <tr>{head.map((h, i) => <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr>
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

/** One small bar chart (inline SVG, no dependency): `title` is each bar's tooltip, `value` null draws no bar. */
export function Bars({ data, label, caption }: { data: { key: string; value: number | null; title: string }[]; label: string; caption?: ReactNode }) {
  const max = Math.max(1e-9, ...data.map((d) => d.value ?? 0));
  const w = 600 / Math.max(1, data.length);
  return (
    <figure className="rounded-md border border-border bg-card p-4">
      <svg viewBox="0 0 600 80" preserveAspectRatio="none" className="h-24 w-full" role="img" aria-label={label}>
        {data.map((d, i) => {
          const h = ((d.value ?? 0) / max) * 72;
          return <rect key={d.key} x={i * w + 1} y={78 - h} width={Math.max(1, w - 2)} height={Math.max(h, d.value ? 2 : 0)} className="fill-primary/70 hover:fill-primary"><title>{d.title}</title></rect>;
        })}
      </svg>
      {caption && <figcaption className="mt-2 text-xs text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}

/** A filter chip button (pressed state in the aria and the fill). */
export const Chip = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-pressed={on} onClick={onClick}
    className={`h-7 cursor-pointer rounded-full border px-2.5 text-xs font-medium transition-colors ${on ? 'border-foreground bg-foreground text-background' : 'border-border-strong text-muted-foreground hover:text-foreground'}`}>{children}</button>
);
