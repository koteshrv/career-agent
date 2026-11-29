import { cn } from '../lib/utils';
import { nf, label, countryName, type Count } from '../lib/stats';

/** Plain horizontal bars: a bar's width is its share of the largest count. Rows are buttons when `onPick` is given. */
export function Bars({ rows, selected = [], onPick, max, pretty = false, country = false, show }: {
  rows: Count[]; selected?: string[]; onPick?: (key: string) => void; max?: number; pretty?: boolean; country?: boolean; show?: (key: string) => string;
}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="space-y-1">
      {rows.map((r) => {
        const on = selected.includes(r.key);
        const body = (
          <>
            <span className="relative z-10 flex min-w-0 flex-1 items-center justify-between gap-3 px-2 py-1.5 text-sm">
              <span className={cn('truncate', on && 'font-medium')}>{show ? show(r.key) : country ? countryName(r.key) : pretty ? label(r.key) : r.key}</span>
              <span className="tabular-nums text-foreground/80">{nf.format(r.count)}</span>
            </span>
            <span aria-hidden="true" className={cn('absolute inset-y-0 left-0 rounded-sm', on ? 'bg-primary/30' : 'bg-primary/20')} style={{ width: `${Math.max(2, (r.count / top) * 100)}%` }} />
          </>
        );
        const cls = 'relative flex w-full overflow-hidden rounded-sm text-left';
        return (
          <li key={r.key}>
            {onPick
              ? <button type="button" aria-pressed={on} onClick={() => onPick(r.key)} className={cn(cls, 'hover:bg-muted/60 max-lg:min-h-11 focus-visible:outline-2 outline-ring', on && 'ring-1 ring-primary')}>{body}</button>
              : <div className={cls}>{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}
