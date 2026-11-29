import { useCallback, useEffect, useRef, useState } from 'react';
import { mutate } from 'swr';
import { Search } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/field';
import { useToast } from '../ui/toast';
import { cn } from '../../lib/utils';
import { selfhost, type Board } from '../../lib/selfhost';
import { useBoardPresets } from './useSelfhost';

const PAGE = 50;

/** Company boards the crawler reads: preset chips, search, a checkbox per board and bulk select. Shared by the setup wizard and Settings. */
export function BoardPicker({ onChange, listHeight = 'max-h-96' }: { onChange?: (selected: number) => void; listHeight?: string }) {
  const toast = useToast();
  const { data: presets } = useBoardPresets();
  const [q, setQ] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const [rows, setRows] = useState<Board[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | undefined>();
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; });

  const load = useCallback(async (query: string, only: boolean, from?: string) => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const page = await selfhost().boards({ q: query.trim() || undefined, selected: only || undefined, limit: PAGE, cursor: from });
      if (mine !== seq.current) return;
      setRows((r) => (from ? [...r, ...page.rows] : page.rows));
      setCursor(page.next_cursor ?? null);
      setTotal(page.total);
      setSelected(page.selected);
      setError('');
      onChangeRef.current?.(page.selected);
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : 'Could not load the boards.');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  // A search waits for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => void load(q, onlySelected), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, onlySelected, load]);

  const apply = async (change: { select?: string[]; unselect?: string[]; preset?: string }) => {
    setBusy(true);
    try {
      await selfhost().putBoards(change);
      await Promise.all([load(q, onlySelected), mutate('selfhost:status')]);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not change the boards.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggle = (b: Board) => void apply(b.selected ? { unselect: [b.id] } : { select: [b.id] });
  const ids = rows.map((r) => r.id);
  const allShown = rows.length > 0 && rows.every((r) => r.selected);

  return (
    <div className="space-y-4">
      {presets && presets.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium text-foreground">Start from a set</p>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <button key={p.id} type="button" disabled={busy} onClick={() => void apply({ preset: p.id })} className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border-strong bg-card px-3 text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-50">
                {p.label}<span className="text-muted-foreground tabular-nums">{p.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search companies" aria-label="Search boards" className="pl-9" />
        </div>
        <label className="inline-flex h-10 cursor-pointer select-none items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} className="size-4 accent-foreground" />
          Selected only
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground" role="status" aria-live="polite">
          <span className="font-medium text-foreground tabular-nums">{selected}</span> selected{total !== undefined ? <> · {total} {q || onlySelected ? 'match' : 'boards'}</> : null}
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" disabled={busy || rows.length === 0 || allShown} onClick={() => void apply({ select: ids })}>Select shown</Button>
          <Button size="sm" variant="ghost" disabled={busy || !rows.some((r) => r.selected)} onClick={() => void apply({ unselect: rows.filter((r) => r.selected).map((r) => r.id) })}>Clear shown</Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">{error} <button type="button" className="underline underline-offset-4" onClick={() => void load(q, onlySelected)}>Try again</button></p>
      ) : (
        <ul className={cn('divide-y divide-border overflow-y-auto rounded-xs border border-border-strong bg-card', listHeight)} aria-busy={loading}>
          {rows.map((b) => (
            <li key={b.id}>
              <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 hover:bg-muted">
                <input type="checkbox" checked={b.selected} disabled={busy} onChange={() => toggle(b)} className="size-4 shrink-0 accent-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{b.company}</span>
                  <span className="block truncate text-xs text-muted-foreground">{[b.provider, b.country, b.domain].filter(Boolean).join(' · ')}</span>
                </span>
              </label>
            </li>
          ))}
          {!loading && rows.length === 0 && <li className="px-3.5 py-8 text-center text-sm text-muted-foreground">{onlySelected && !q ? 'No boards selected yet.' : 'No boards match.'}</li>}
          {loading && rows.length === 0 && <li className="px-3.5 py-8 text-center text-sm text-muted-foreground">Loading boards</li>}
          {cursor && (
            <li className="p-2 text-center">
              <Button size="sm" variant="ghost" loading={loading} onClick={() => void load(q, onlySelected, cursor)}>Show more</Button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
