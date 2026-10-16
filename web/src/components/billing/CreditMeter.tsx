import { cn } from '../../lib/utils';
import type { Usage } from '../../lib/saas/types';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** AI credits used this period, as a bar with the reset date. */
export function CreditMeter({ usage, className }: { usage: Usage; className?: string }) {
  const { creditsIncluded: total, creditsUsed: used, resetsAt } = usage;
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  const left = Math.max(0, total - used);
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">AI credits</span>
        <span className="tabular-nums text-muted-foreground">
          {used.toLocaleString()} of {total.toLocaleString()} used
        </span>
      </div>
      <div
        role="meter"
        aria-label="AI credits used"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(used, total)}
        aria-valuetext={`${used} of ${total} AI credits used, ${left} left`}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full transition-[width]', pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-warning' : 'bg-primary')}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {left.toLocaleString()} left{resetsAt ? ` · resets ${fmtDate(resetsAt)}` : ''}
      </p>
    </div>
  );
}
