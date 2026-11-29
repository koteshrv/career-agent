import { BETA_FREE } from '../lib/beta';
import { Link, useLocation } from 'react-router-dom';
import { Button } from './ui/button';
import { useAuth } from '../context/AuthContext';
import { capNotice, resetPhrase } from '../lib/saas/limits';
import { cn } from '../lib/utils';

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
 * The daily browsing cap is used up (429 daily_quota). Shown beside what is already loaded, never instead of it.
 * No numbers: the cap is there to keep bots out, not to sell plans.
 */
export function QuotaNotice({ className }: { className?: string }) {
  const { session } = useAuth();
  return (
    <div role="status" className={cn('bg-card px-4 py-4 sm:px-5', className)}>
      <p className="text-sm font-medium text-foreground">You’ve reached today’s browsing limit.</p>
      <p className="mt-1 text-sm text-muted-foreground">
        We cap browsing to keep bots out.{session ? '' : ' A free account gets more room.'}
      </p>
      {!session && <Cta action="sign_in" />}
      <p className="mt-2 text-xs text-muted-foreground">{resetLine()}</p>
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
