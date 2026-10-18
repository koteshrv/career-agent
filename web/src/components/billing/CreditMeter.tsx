import { cn } from '../../lib/utils';
import { ALLOWANCE_NAMES, ALLOWANCES, credits as fmt } from '../../lib/saas/limits';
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
      aria-valuetext={`${fmt(used)} of ${fmt(total)} ${label.toLowerCase()} used, ${fmt(Math.max(0, total - used))} left`}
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
 * This month's AI credits as one bar, with what is left and the reset date. An older API's per-feature allowances show
 * one bar each; the oldest API's unweighted pool shows as the one bar too.
 */
export function CreditMeter({ usage, className }: { usage: Usage; className?: string }) {
  const resetsAt = usage.resets_at ?? usage.resetsAt;
  if (usage.features && !usage.credits) {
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
  const { limit: total, used } = usage.credits ?? { limit: usage.creditsIncluded, used: usage.creditsUsed };
  const left = Math.max(0, total - used);
  const bonus = usage.credits?.bonus ?? 0;
  const bonusExpires = usage.credits?.bonus_expires_at;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">AI credits</span>
        <span className="tabular-nums text-muted-foreground">
          {fmt(used)} of {fmt(total)} used
        </span>
      </div>
      <Bar used={used} total={total} label="AI credits" />
      <p className="text-xs text-muted-foreground">
        {fmt(left)} left{resetsAt ? ` · resets ${fmtDate(resetsAt)}` : ''}
      </p>
      {bonus > 0 && (
        <p className="text-xs text-foreground">
          +{fmt(bonus)} bonus{bonusExpires ? ` (expires ${fmtDate(bonusExpires)})` : ''}
        </p>
      )}
    </div>
  );
}
