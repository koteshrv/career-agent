import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/field';
import { useToast } from '../ui/toast';
import { saas, type MyInviteLink } from '../../lib/saas/client';

/** "Invite friends for Pro days" (GET /v1/referrals/mine): the link, Copy and the counts. Hidden until the API answers. */
export function InvitePassCard() {
  const [d, setD] = useState<MyInviteLink | null>(null);
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  useEffect(() => { saas().myInviteLink().then(setD, () => {}); }, []);
  if (!d) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(d.url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { toast('Could not copy. Select the link and copy it yourself.', 'error'); }
  };
  return (
    <section aria-labelledby="invite-pass" className="mt-4 rounded-md border border-border bg-card p-4">
      <h2 id="invite-pass" className="text-base font-semibold text-foreground">Invite friends, get Pro days</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        A friend who joins with your link gets {d.invitee_days} days of Pro. You get {d.inviter_days} more days for each one, up to {d.cap} friends.
      </p>
      <div className="mt-3 flex gap-2">
        <Input readOnly aria-label="Your invite link" value={d.url} onFocus={(e) => e.currentTarget.select()} />
        <Button onClick={copy} aria-live="polite">{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
        {([['Visited', d.invited], ['Joined', d.joined], ['Days earned', d.days_earned]] as const).map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-lg font-semibold tabular-nums text-foreground">{v}</dd></div>
        ))}
      </dl>
    </section>
  );
}
