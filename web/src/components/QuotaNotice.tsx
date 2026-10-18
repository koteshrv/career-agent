import { Link, useLocation } from 'react-router-dom';
import { Button } from './ui/button';
import { useAuth } from '../context/AuthContext';
import { useAllowances, useFreeCredits } from '../lib/saas/hooks';
import { FEED_LIMITS, resetPhrase } from '../lib/saas/limits';
import { planById } from '../lib/saas/plans';
import { cn } from '../lib/utils';

const n = (v: number) => v.toLocaleString('en-US');

/** "Resets at midnight UTC, at 5:30 AM your time." The local time only where it differs from UTC. */
function resetLine(now = new Date()) {
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return now.getTimezoneOffset() === 0 ? 'Resets at midnight UTC.' : `Resets at midnight UTC, ${resetPhrase(midnight.toISOString(), now)} your time.`;
}

/**
 * The daily job-index quota is used up (429 daily_quota). Shown beside what is already loaded, never instead of it:
 * signed out it offers a free account, Free offers Pro, Pro just says when it resets.
 */
export function QuotaNotice({ className }: { className?: string }) {
  const { session } = useAuth();
  const location = useLocation();
  const freeCredits = useFreeCredits();
  const allowances = useAllowances();
  const plan = session ? session.subscription.plan : null;
  const pro = planById('pro');

  const title = plan ? `You’ve browsed today’s ${n(FEED_LIMITS[plan])} postings.` : 'You’ve browsed today’s free limit.';
  const body =
    plan === 'pro'
      ? null
      : plan === 'free'
        ? `Pro raises it to ${n(FEED_LIMITS.pro)} postings a day${allowances ? `, with ${n(allowances.pro.evaluate)} job match evaluations and ${n(allowances.pro.draft)} drafts a month` : ` and adds ${n(pro.credits)} AI credits a month`}.`
        : `Create a free account to keep going: ${n(FEED_LIMITS.free)} postings a day${allowances ? `, with ${n(allowances.free.evaluate)} job match evaluations and ${n(allowances.free.draft)} drafts a month` : freeCredits > 0 ? ` and ${n(freeCredits)} AI credits a month` : ''}.`;

  return (
    <div role="status" className={cn('bg-card px-4 py-4 sm:px-5', className)}>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {body && <p className="mt-1 text-sm text-muted-foreground">{body}</p>}
      {plan !== 'pro' && (
        <Button asChild variant="primary" size="sm" className="mt-3">
          {plan ? <Link to="/pricing">Upgrade to Pro</Link> : <Link to={`/signin?next=${encodeURIComponent(location.pathname + location.search)}`}>Create a free account</Link>}
        </Button>
      )}
      <p className="mt-2 text-xs text-muted-foreground">{resetLine()}</p>
    </div>
  );
}
