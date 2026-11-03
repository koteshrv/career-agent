import { BETA_FREE } from '../lib/beta';
import { Link, useLocation } from 'react-router-dom';
import { Button } from './ui/button';
import { useAuth } from '../context/AuthContext';
import { capNotice, DAILY_LIMIT_NOTICE, DAILY_LIMITS, RESULT_LIMITS, resetPhrase } from '../lib/saas/limits';
import { cn } from '../lib/utils';

const n = (v: number) => v.toLocaleString('en-US');

/** "Resets at midnight UTC, at 5:30 AM your time." The local time only where it differs from UTC. */
function resetLine(now = new Date()) {
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return now.getTimezoneOffset() === 0 ? 'Resets at midnight UTC.' : `Resets at midnight UTC, ${resetPhrase(midnight.toISOString(), now)} your time.`;
}

/** Sign in (back to this page) or upgrade. */
function Cta({ action }: { action: 'sign_in' | 'upgrade' }) {
  const location = useLocation();
  return (
    <Button asChild variant="primary" size="sm" className="mt-3">
      {action === 'upgrade'
        ? <Link to="/pricing">Upgrade to Pro</Link>
        : <Link to={`/signin?next=${encodeURIComponent(location.pathname + location.search)}`}>Create a free account</Link>}
    </Button>
  );
}

/**
 * The daily safety net is used up (429 daily_quota). Shown beside what is already loaded, never instead of it:
 * signed out it offers a free account, Free offers Pro, Pro just says when it resets.
 */
export function QuotaNotice({ className }: { className?: string }) {
  const { session } = useAuth();
  // The 149 pass ('basic') browses as Free does, and has no higher plan to offer.
  const paidPass = session?.subscription.plan === 'basic' || session?.subscription.plan === 'pro';
  const plan: 'free' | 'pro' | null = session ? (session.subscription.plan === 'pro' ? 'pro' : 'free') : null;

  const title = BETA_FREE && plan ? DAILY_LIMIT_NOTICE : plan ? `You’ve browsed today’s ${n(DAILY_LIMITS[plan])} postings.` : 'You’ve reached today’s limit without an account.';
  const body =
    plan === 'pro' || (BETA_FREE && plan)
      ? null
      : plan === 'free' && !BETA_FREE
        ? (paidPass ? null : 'Pro adds the AI that scores and drafts each application. Browsing limits are the same on every plan.')
        : `Create a free account to keep searching, with up to ${n(RESULT_LIMITS.free)} results per search.`;

  return (
    <div role="status" className={cn('bg-card px-4 py-4 sm:px-5', className)}>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {body && <p className="mt-1 text-sm text-muted-foreground">{body}</p>}
      {plan !== 'pro' && !paidPass && !(BETA_FREE && plan) && <Cta action={plan ? 'upgrade' : 'sign_in'} />}
      {!(BETA_FREE && plan) && <p className="mt-2 text-xs text-muted-foreground">{resetLine()}</p>}
    </div>
  );
}

/** The end of a search the API capped for this caller (`capped: true`): sign in, upgrade, or narrow the search. */
export function ResultCapNotice({ reason, cap, className }: { reason: unknown; cap: unknown; className?: string }) {
  // During the beta an 'upgrade' cap reads as a plain narrow-your-search notice, with no Pro numbers or button.
  const { title, body, action } = capNotice(BETA_FREE && reason === 'upgrade' ? 'narrow' : reason, cap);
  return (
    <div role="status" className={cn('bg-card px-4 py-4 sm:px-5', className)}>
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{body}</p>
      {action && <Cta action={action} />}
    </div>
  );
}
