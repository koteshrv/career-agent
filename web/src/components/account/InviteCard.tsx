import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, Gift, Share2, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/field';
import { IconButton } from '../ui/icon-button';
import { useToast } from '../ui/toast';
import { useReferrals } from '../../lib/saas/hooks';
import { shareLinks } from '../../lib/referral';
import { formatDate } from './format';
import { cn } from '../../lib/utils';

const DISMISS_KEY = 'ca_invite_dismissed';
const SHARE_TEXT = 'I use CareerAgent to find jobs and score them against my resume. Sign up with my link and we both get 20 AI credits:';
const nextMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toLocaleDateString(undefined, { day: 'numeric', month: 'long', timeZone: 'UTC' });
};
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * "Invite friends, get credits" (GET /v1/referrals): the link, Copy, share buttons and this month's progress. Hidden
 * until the API answers, so an API without referrals shows nothing. Sharing is optional and earns nothing by itself:
 * credits come only when a friend creates an account.
 */
export function InviteCard({ compact = false, className }: { compact?: boolean; className?: string }) {
  const { data } = useReferrals();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try { return compact && localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
  });
  if (!data || dismissed) return null;

  const per = data.credits_per_referral ?? 20;
  const left = Math.max(0, data.cap - data.rewarded_this_month);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const links = shareLinks(data.url, SHARE_TEXT);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('Could not copy. Select the link and copy it yourself.', 'error');
    }
  };
  const share = () => void navigator.share({ title: 'CareerAgent', text: SHARE_TEXT, url: data.url }).catch(() => {});

  if (compact) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-card px-3 py-2', className)}>
        <Gift className="size-4 shrink-0 text-primary-text" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm text-foreground">
          Invite friends: you both get {per} AI credits.{' '}
          <Link to="/account#invite" className="text-muted-foreground underline-offset-2 hover:underline">Details</Link>
        </p>
        <div className="flex items-center gap-1">
          {canShare ? (
            <Button size="sm" onClick={share}><Share2 />Share</Button>
          ) : (
            <Button size="sm" onClick={copy} aria-live="polite">{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy link'}</Button>
          )}
          <IconButton
            size="sm"
            label="Hide the invite"
            onClick={() => {
              setDismissed(true);
              try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* hidden for this visit only */ }
            }}
          >
            <X />
          </IconButton>
        </div>
      </div>
    );
  }

  const progress = data.rewarded_this_month > 0
    ? `${plural(data.rewarded_this_month, 'friend')} joined this month, ${plural(data.rewarded_this_month * per, 'credit')} earned; `
    : 'No friends have joined this month yet; ';
  return (
    <div className={cn('flex flex-col gap-4', className)}>
      <div className="flex gap-2">
        <Input readOnly value={data.url} aria-label="Your invite link" className="min-w-0 font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
        <Button variant="primary" size="lg" onClick={copy} className="shrink-0">
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="sr-only">{copied ? 'Link copied' : ''}</p>
      <div className="flex flex-wrap gap-2">
        {canShare && <Button size="sm" onClick={share}><Share2 />Share</Button>}
        <Button asChild size="sm"><a href={links.whatsapp} target="_blank" rel="noopener noreferrer">WhatsApp</a></Button>
        <Button asChild size="sm"><a href={links.linkedin} target="_blank" rel="noopener noreferrer">LinkedIn</a></Button>
        <Button asChild size="sm"><a href={links.x} target="_blank" rel="noopener noreferrer">X</a></Button>
      </div>
      <div className="flex flex-col gap-1 border-t border-border pt-4 text-sm">
        <p className="text-foreground">
          {progress}
          {left > 0 ? `${plural(left, 'invite')} left this month.` : `that is this month's ${data.cap}. Friends can still join; credits for new invites start again on ${nextMonth()}.`}
        </p>
        {data.bonus_credits_left > 0 && (
          <p className="text-muted-foreground">
            You have {plural(data.bonus_credits_left, 'bonus credit')}
            {data.bonus_expires_at ? `, the first expiring ${formatDate(data.bonus_expires_at)}` : ''}. They are spent after your monthly credits.
          </p>
        )}
        <p className="text-muted-foreground">
          <Link to="/help/invite-friends" className="text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">How invites work</Link>
        </p>
      </div>
    </div>
  );
}
