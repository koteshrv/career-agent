import { useEffect, useRef, useState } from 'react';
import { ArrowDownUp, Check, Lock } from 'lucide-react';
import { cn } from '../lib/utils';

export type SortKey = 'best' | 'ai' | 'newest';
const OPTIONS: { key: SortKey; label: string; buttonLabel?: string }[] = [
  { key: 'best', label: 'Best match' },
  { key: 'newest', label: 'Newest first', buttonLabel: 'Newest' },
  { key: 'ai', label: 'AI score' },
];

/** Sort the loaded list, plus a filter for jobs that already have an AI review. */
export function SortMenu({
  sort,
  onSort,
  aiOnly,
  onAiOnly,
  canAi,
  disableBest = false,
}: {
  sort: SortKey;
  onSort: (k: SortKey) => void;
  aiOnly: boolean;
  onAiOnly: (on: boolean) => void;
  canAi: boolean;
  disableBest?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const options = OPTIONS.filter((o) => o.key !== 'ai' || canAi);
  const current = options.find((o) => o.key === sort);
  const currentLabel = current?.buttonLabel ?? current?.label ?? 'Best match';
  const isDefault = disableBest ? sort === 'newest' && !aiOnly : sort === 'best' && !aiOnly;
  const changed = !isDefault;
  return (
    <div ref={root} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={cn('inline-flex h-9 max-sm:min-h-11 items-center gap-1.5 whitespace-nowrap rounded-xs border px-3 text-sm hover:bg-muted cursor-pointer', changed ? 'border-foreground text-foreground' : 'border-border text-muted-foreground hover:text-foreground')}>
        <ArrowDownUp className="size-3.5" aria-hidden="true" />
        <span>Sort: {currentLabel}</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-56 rounded-md border border-border bg-popover p-1 text-sm shadow-lg">
          {options.map((o) => {
            if (o.key === 'best' && disableBest) {
              return (
                <div
                  key={o.key}
                  role="menuitem"
                  aria-disabled="true"
                  className="flex w-full flex-col gap-0.5 rounded-sm px-2.5 py-1.5 text-left opacity-50 blur-[0.3px] cursor-not-allowed select-none"
                >
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{o.label}</span>
                  </span>
                  <span className="text-[11px] text-muted-foreground">Sign in for best match</span>
                </div>
              );
            }
            return (
              <button key={o.key} type="button" role="menuitemradio" aria-checked={sort === o.key} onClick={() => { onSort(o.key); setOpen(false); }}
                className="flex w-full items-center justify-between rounded-sm px-2.5 py-2 text-left hover:bg-muted cursor-pointer">
                {o.label}
                {sort === o.key && <Check className="size-4" aria-hidden="true" />}
              </button>
            );
          })}
          {canAi && (
            <button type="button" role="menuitemcheckbox" aria-checked={aiOnly} onClick={() => onAiOnly(!aiOnly)}
              className="mt-1 flex w-full items-center justify-between border-t border-border px-2.5 py-2 text-left hover:bg-muted cursor-pointer">
              Only AI-reviewed jobs
              {aiOnly && <Check className="size-4" aria-hidden="true" />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
