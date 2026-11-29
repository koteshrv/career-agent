import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { Button } from './ui/button';
import { useToast } from './ui/toast';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { useFollows } from '../lib/saas/hooks';
import { LIMIT_MESSAGES } from '../lib/alerts';
import { useSignedInAction } from './auth/RequireAccount';
import { cn } from '../lib/utils';

interface FollowButtonProps {
  company: string;
  variant?: 'button' | 'link';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/** Follow / Following toggle for a company. Hidden on an API without follows. */
export function FollowButton({ company, variant = 'button', size = 'lg', className }: FollowButtonProps) {
  const { session } = useAuth();
  const toast = useToast();
  const signedIn = useSignedInAction();
  const { data, mutate, error } = useFollows();
  const [busy, setBusy] = useState(false);

  // If signed in and the follows endpoint errors (e.g. 404 on older API), hide the control.
  if (session && error) return null;

  const existing = data?.follows.find((f) => f.company.toLowerCase() === company.toLowerCase());

  const toggle = () => signedIn(async () => {
    setBusy(true);
    try {
      if (existing) {
        await saas().unfollow(existing.id);
        toast(`Unfollowed ${company}`, 'success');
      } else {
        await saas().followCompany(company);
        toast(`Following ${company}. See updates under Following.`, 'success');
      }
      await mutate();
    } catch (e) {
      toast(e instanceof ApiError && e.code === 'limit_reached' ? LIMIT_MESSAGES.follow : 'Could not change this follow.', 'error');
    } finally {
      setBusy(false);
    }
  });

  const label = existing ? `Following ${company}. Click to unfollow` : `Follow ${company}`;

  if (variant === 'link') {
    return (
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-pressed={Boolean(existing)}
        aria-label={label}
        title={label}
        className={cn(
          'inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer rounded-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground',
          existing && 'text-foreground font-medium',
          className
        )}
      >
        {existing ? <Check className="size-3 text-success" aria-hidden="true" /> : <Plus className="size-3" aria-hidden="true" />}
        <span>{existing ? 'Following' : `Follow ${company}`}</span>
      </button>
    );
  }

  return (
    <Button
      size={size}
      variant="secondary"
      onClick={toggle}
      disabled={busy}
      aria-pressed={Boolean(existing)}
      aria-label={label}
      title={label}
      className={cn('shrink-0', className)}
    >
      {existing ? <Check className="size-4 text-success" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
      <span className="truncate max-w-[200px]">{existing ? 'Following' : `Follow ${company}`}</span>
    </Button>
  );
}
