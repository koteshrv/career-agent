import { Check, Send } from 'lucide-react';
import type { Job } from '../lib/api';
import { addTrackedApplication, updateApplicationStatus } from '../lib/profileStorage';
import { useStoredApplications } from '../lib/useStoredApplications';
import { Button } from './ui/button';
import { useToast } from './ui/toast';

/**
 * "I applied": moves the posting to APPLIED in the pipeline (the same tracker the Pipeline page reads, so in a
 * self-hosted build that is the job's row in the local database). Adds it first if it is not tracked yet.
 */
export function AppliedButton({ job, size = 'lg' }: { job: Job; size?: 'sm' | 'lg' }) {
  const [apps, refresh] = useStoredApplications();
  const toast = useToast();
  const tracked = apps.find((a) => a.id === job.id || (Boolean(a.url) && (a.url === job.url || a.url === job.apply_url)));
  const applied = tracked && (tracked.status === 'APPLIED' || tracked.status === 'INTERVIEWING' || tracked.status === 'OFFER');

  const mark = () => {
    if (tracked) updateApplicationStatus(tracked.id, 'APPLIED');
    else addTrackedApplication({ id: job.id, company: job.company, title: job.title, url: job.url, location: job.location || undefined, atsProvider: job.ats_provider, status: 'APPLIED' });
    refresh();
    toast('Marked as applied. It is in your pipeline with a follow-up in three days.', 'success');
  };

  return (
    <Button size={size} variant="secondary" onClick={mark} disabled={applied} aria-pressed={Boolean(applied)} title={applied ? 'This posting is in your pipeline as applied' : 'Move this posting to Applied in your pipeline'}>
      {applied ? <Check className="text-success" /> : <Send />}
      {applied ? 'Applied' : 'I applied'}
    </Button>
  );
}
