import { Check, Send } from 'lucide-react';
import type { Job } from '../lib/api';
import { APPLIED_TOAST, isApplied, markApplied, trackedFor } from '../lib/applyFlow';
import { useStoredApplications } from '../lib/useStoredApplications';
import { Button } from './ui/button';
import { useToast } from './ui/toast';
import { useSignedInAction } from './auth/RequireAccount';

/** "I applied". */
export function AppliedButton({ job, size = 'lg' }: { job: Job; size?: 'sm' | 'lg' }) {
  const [apps] = useStoredApplications();
  const toast = useToast();
  const applied = isApplied(trackedFor(apps, job));
  const signedIn = useSignedInAction();

  const mark = () => signedIn(() => {
    markApplied(job);
    toast(APPLIED_TOAST, 'success');
  });

  return (
    <Button size={size} variant="secondary" onClick={mark} disabled={applied} aria-pressed={applied} title={applied ? 'This posting is in your pipeline as applied' : 'Move this posting to Applied in your pipeline'}>
      {applied ? <Check className="text-success" /> : <Send />}
      {applied ? 'Applied' : 'I applied'}
    </Button>
  );
}
