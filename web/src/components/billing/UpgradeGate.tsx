import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Sparkles, LogIn } from 'lucide-react';
import { Button, type ButtonProps } from '../ui/button';
import { UpgradeDialog } from './UpgradeDialog';
import { BETA_FREE } from '../../lib/beta';
import { useAuth } from '../../context/AuthContext';
import { useAiGate } from '../../lib/saas/flags';
import type { Feature } from '../../lib/saas/types';
import { ALLOWANCE_NAMES, ALLOWANCE_OF, CREDIT_WEIGHTS, KIND_OF, credits, creditsLeft, limitInfo } from '../../lib/saas/limits';

interface UpgradeGateProps {
  feature: Feature;
  /** The AI control, rendered as-is when the user may use it. */
  children: ReactNode;
  size?: ButtonProps['size'];
  className?: string;
}

/**
 * Wraps an AI control. Signed out: "Sign in to use AI". A plan without AI: "Upgrade" (opens the upgrade dialog).
 * Not enough credits left for this feature: on Pro a disabled "Credits used up, resets 1 Nov"; on Free the
 * same words open the upgrade dialog. Otherwise the children.
 * The server re-checks every AI call; this only keeps people from hitting a 402.
 */
export function UpgradeGate({ feature, children, size = 'md', className }: UpgradeGateProps) {
  const gate = useAiGate(feature);
  const { session } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);

  if (gate === 'ok') return <>{children}</>;
  // Still checking the session: show the control but keep it inert, so nothing flashes or fires early.
  if (gate === 'loading') return <div className="contents" inert aria-busy="true">{children}</div>;

  if (gate === 'signin') {
    const next = encodeURIComponent(location.pathname + location.search);
    return (
      <Button asChild variant="primary" size={size} className={className}>
        <Link to={`/signin?next=${next}`}>
          <LogIn />
          Sign in to use AI
        </Link>
      </Button>
    );
  }

  if (gate === 'upgrade') {
    return (
      <>
        <Button variant="primary" size={size} className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <Sparkles />
          {BETA_FREE ? 'Not available' : 'Upgrade'}
        </Button>
        <UpgradeDialog open={open} onClose={() => setOpen(false)} />
      </>
    );
  }

  const usage = session?.usage;
  const resets = usage?.resets_at ?? usage?.resetsAt;
  const day = resets ? new Date(resets).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  const plan = BETA_FREE ? 'pro' : session?.subscription.plan ?? 'free'; // no upgrade offers during the beta
  const allowance = ALLOWANCE_OF[feature];
  // The credit pool (a tailored resume can need more than is left); an older API's per-feature allowance, or its unweighted pool.
  const left = usage ? creditsLeft(usage) : 0;
  const weight = { ...CREDIT_WEIGHTS, ...usage?.weights }[KIND_OF[feature]] ?? 1;
  const what = usage?.credits ? 'Credits' : usage?.features ? ALLOWANCE_NAMES[allowance].many.replace(/^./, (c) => c.toUpperCase()) : 'Credits';
  const label = usage?.credits && left > 0
    ? `Needs ${credits(weight)} credits, ${credits(left)} left`
    : `${what} used up${day ? `, resets ${day}` : ''}`;
  if ((usage?.credits || usage?.features) && plan !== 'pro' && plan !== 'basic') {
    const reason = usage?.credits
      ? limitInfo(402, { code: 'out_of_credits', needed: weight, left, resetsAt: resets }, plan)?.message
      : limitInfo(402, { code: 'allowance_exhausted', feature: allowance, limit: usage?.features?.[allowance]?.limit, resetsAt: resets }, plan)?.message;
    return (
      <>
        <Button size={size} className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <Sparkles />
          {label}
        </Button>
        <UpgradeDialog open={open} onClose={() => setOpen(false)} reason={reason} />
      </>
    );
  }
  return (
    <>
      <Button size={size} className={className} disabled aria-disabled="true" title={`Not enough ${what.toLowerCase()} left this period`}>
        <Sparkles />
        {label}
      </Button>
      <span className="flex items-center gap-3 text-sm">
        <Link to="/pricing" className="underline underline-offset-2">Upgrade</Link>
        <Link to="/account#invite-pass" className="underline underline-offset-2">Invite a friend</Link>
      </span>
    </>
  );
}
