import { cn } from '../../lib/utils';
import { ALLOWANCE_NAMES, ALLOWANCES } from '../../lib/saas/limits';
import type { Usage } from '../../lib/saas/types';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

function Bar({ used, total, label }: { used: number; total: number; label: string }) {
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
  return (
    <div
      role="meter"
      aria-label={`${label} used`}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={Math.min(used, total)}
      aria-valuetext={`${used} of ${total} ${label.toLowerCase()} used, ${Math.max(0, total - used)} left`}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn('h-full rounded-full transition-[width]', pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-warning' : 'bg-primary')}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/**
 * This month's AI allowances: one bar per feature with its used / limit, and the reset date. An older API has one
 * pool of AI credits instead, shown as one bar.
 */
export function CreditMeter({ usage, className }: { usage: Usage; className?: string }) {
  const resetsAt = usage.resets_at ?? usage.resetsAt;
  if (usage.features) {
    const rows = ALLOWANCES.flatMap((f) => (usage.features?.[f]?.limit ? [{ f, ...usage.features[f]! }] : []));
    return (
      <div className={cn('flex flex-col gap-3', className)}>
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className="font-medium text-foreground">AI this month</span>
          {resetsAt && <span className="text-xs text-muted-foreground">Resets {fmtDate(resetsAt)}</span>}
        </div>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          {rows.map(({ f, used, limit }) => {
            const label = cap(ALLOWANCE_NAMES[f].many);
            return (
              <div key={f} className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums text-foreground">{used.toLocaleString()} of {limit.toLocaleString()}</dd>
                </div>
                <Bar used={used} total={limit} label={label} />
              </div>
            );
          })}
        </dl>
      </div>
    );
  }
  const { creditsIncluded: total, creditsUsed: used } = usage;
  const left = Math.max(0, total - used);
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">AI credits</span>
        <span className="tabular-nums text-muted-foreground">
          {used.toLocaleString()} of {total.toLocaleString()} used
        </span>
      </div>
      <Bar used={used} total={total} label="AI credits" />
      <p className="text-xs text-muted-foreground">
        {left.toLocaleString()} left{resetsAt ? ` · resets ${fmtDate(resetsAt)}` : ''}
      </p>
    </div>
  );
}
