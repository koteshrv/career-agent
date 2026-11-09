import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { Button } from './ui/button';
import { useToast } from './ui/toast';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { useFollows } from '../lib/saas/hooks';
import { LIMIT_MESSAGES } from '../lib/alerts';

/** Follow / Following toggle for a company. Hidden signed out and on an API without follows. */
export function FollowButton({ company }: { company: string }) {
  const { session } = useAuth();
  const toast = useToast();
  const { data, mutate } = useFollows();
  const [busy, setBusy] = useState(false);
  if (!session || !data) return null;
  const existing = data.follows.find((f) => f.company.toLowerCase() === company.toLowerCase());
  const toggle = async () => {
    setBusy(true);
    try {
      if (existing) await saas().unfollow(existing.id);
      else await saas().followCompany(company);
      await mutate();
    } catch (e) {
      toast(e instanceof ApiError && e.code === 'limit_reached' ? LIMIT_MESSAGES.follow : 'Could not change this follow.', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="secondary" onClick={toggle} disabled={busy} aria-pressed={Boolean(existing)}>
      {existing ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
      {existing ? 'Following' : 'Follow'}
    </Button>
  );
}
