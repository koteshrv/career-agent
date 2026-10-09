import { cn } from '../../lib/utils';
import type { PlanId } from '../../lib/saas/types';

/** Small "Free" / "Pro" label. Text, not color alone, carries the plan. */
export function PlanBadge({ plan, className }: { plan: PlanId; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center rounded-full px-2 text-xs font-semibold',
        plan === 'pro' ? 'bg-primary-soft text-primary-text' : 'bg-muted text-muted-foreground',
        className
      )}
    >
      {plan === 'pro' ? 'Pro' : 'Free'}
    </span>
  );
}
