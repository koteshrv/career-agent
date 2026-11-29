import { BETA_FREE } from '../../lib/beta';
import { SELFHOST } from '../../lib/mode';
import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Popover } from '../ui/popover';
import { Button } from '../ui/button';
import { PlanBadge } from '../billing/PlanBadge';
import { allowanceLeft, credits, creditsLeft } from '../../lib/saas/limits';
import { UserAvatar } from './UserAvatar';

const item = 'flex h-9 w-full items-center rounded-xs px-3 text-sm text-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none';

/** Header account control: Pricing and Sign in when signed out; Upgrade (not on Pro) and the avatar menu when signed in. Shown at every width. */
export function AccountMenu() {
  const { session, loading, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();

  if (loading) return <span className="ml-1 size-8" aria-hidden="true" />;

  if (!session) {
    const onAuthPage = pathname === '/signin' || pathname.startsWith('/auth/');
    return (
      <>
        {!BETA_FREE && <PricingLink />}
        {!onAuthPage && (
          <Button asChild variant="primary" size="sm">
            <Link to={`/signin?next=${encodeURIComponent(pathname + search)}`}>Sign in</Link>
          </Button>
        )}
      </>
    );
  }

  const { user, subscription, usage } = session;
  const isPro = subscription.plan !== 'free' || BETA_FREE; // no Upgrade prompts during the beta
  // The credit pool; an older API's two allowances people spend most, or its unweighted pool.
  const left = usage.features && !usage.credits
    ? `${allowanceLeft(usage, 'ai_evaluate').toLocaleString()} evaluations · ${allowanceLeft(usage, 'ai_drafts').toLocaleString()} drafts left`
    : `${credits(creditsLeft(usage))} AI credits left`;
  const close = () => setOpen(false);

  return (
    <>
    {!isPro && (
      <Button asChild variant="secondary" size="sm" className="mr-1 hidden sm:inline-flex">
        <Link to="/pricing">Upgrade</Link>
      </Button>
    )}
    {subscription.plan !== 'free' && !BETA_FREE && (
      <span className="ml-1 inline-flex h-5 items-center rounded-full border border-border px-1.5 text-xs font-semibold leading-none text-muted-foreground">Pro</span>
    )}
    <div className="relative ml-1">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={`Account: ${user.name || user.email}`}
        className="relative hit flex size-8 max-sm:size-10 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <UserAvatar user={user} />
      </button>
      <Popover open={open} onClose={close} anchorRef={triggerRef} className="w-64">
        <div className="px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-sm font-semibold text-foreground">{SELFHOST ? user.name || 'This machine' : user.name || user.email}</p>
            {!BETA_FREE && <PlanBadge plan={subscription.plan} />}
          </div>
          {!SELFHOST && user.name && <p className="truncate text-sm text-muted-foreground">{user.email}</p>}
          {!BETA_FREE && left && <p className="mt-1 text-xs text-muted-foreground tabular-nums">{left}</p>}
        </div>
        <div className="my-1 h-px bg-border" aria-hidden="true" />
        <nav aria-label="Account">
          <Link to="/profile" onClick={close} className={item}>Profile</Link>
          <Link to="/following" onClick={close} className={item}>Following</Link>
          <Link to="/documents" onClick={close} className={item}>My documents</Link>
          <Link to="/settings" onClick={close} className={item}>Settings</Link>
          {!SELFHOST && <Link to="/account" onClick={close} className={item}>Account</Link>}
          {!BETA_FREE && <Link to="/account/billing" onClick={close} className={item}>Billing</Link>}
          {!isPro && <Link to="/pricing" onClick={close} className={`${item} font-medium text-primary-text`}>Upgrade to Pro</Link>}
          {!SELFHOST && (
            <>
              <div className="my-1 h-px bg-border" aria-hidden="true" />
              <button
                type="button"
                className={item}
                onClick={async () => {
                  close();
                  await signOut();
                  if (pathname.startsWith('/account')) navigate('/jobs');
                }}
              >
                Sign out
              </button>
            </>
          )}
        </nav>
      </Popover>
    </div>
    </>
  );
}

function PricingLink() {
  return (
    <Link to="/pricing" className="relative hit inline-flex h-8 items-center rounded-xs px-2 sm:px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
      Pricing
    </Link>
  );
}
