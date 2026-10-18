import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Sparkles, LogIn } from 'lucide-react';
import { Button, type ButtonProps } from '../ui/button';
import { UpgradeDialog } from './UpgradeDialog';
import { useAuth } from '../../context/AuthContext';
import { useAiGate } from '../../lib/saas/flags';
import type { Feature } from '../../lib/saas/types';
import { ALLOWANCE_NAMES, ALLOWANCE_OF, limitInfo } from '../../lib/saas/limits';

interface UpgradeGateProps {
  feature: Feature;
  /** The AI control, rendered as-is when the user may use it. */
  children: ReactNode;
  size?: ButtonProps['size'];
  className?: string;
}

/**
 * Wraps an AI control. Signed out: "Sign in to use AI". Free: "Upgrade to Pro" (opens the upgrade dialog).
 * This feature's monthly allowance used up: on Pro a disabled "Drafts used up, resets 1 Nov"; on Free the same
 * words open the upgrade dialog. Otherwise the children.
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
          Upgrade to Pro
        </Button>
        <UpgradeDialog open={open} onClose={() => setOpen(false)} />
      </>
    );
  }

  const usage = session?.usage;
  const resets = usage?.resets_at ?? usage?.resetsAt;
  const day = resets ? new Date(resets).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  const allowance = ALLOWANCE_OF[feature];
  // An older API has one pool of credits; a newer one an allowance per feature.
  const what = usage?.features ? ALLOWANCE_NAMES[allowance].many.replace(/^./, (c) => c.toUpperCase()) : 'Credits';
  const label = `${what} used up${day ? `, resets ${day}` : ''}`;
  if (usage?.features && session?.subscription.plan === 'free') {
    const reason = limitInfo(402, { code: 'allowance_exhausted', feature: allowance, limit: usage.features[allowance]?.limit, resetsAt: resets }, 'free')?.message;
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
    <Button size={size} className={className} disabled aria-disabled="true" title={`Your ${what.toLowerCase()} are used up for this period`}>
      <Sparkles />
      {label}
    </Button>
  );
}
