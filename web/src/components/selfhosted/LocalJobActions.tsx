/**
 * What a local instance can do to a posting that the hosted app cannot: move it
 * through the pipeline (its row's status in .data/jobs.db), score it against the
 * stored resume, and go fetch the description the scraper never got.
 */
import { useState } from 'react';
import { Bookmark, Download, Sparkles } from 'lucide-react';
import type { Job } from '../../lib/api';
import { post } from '../../lib/selfhosted/client';
import { saas } from '../../lib/saas/client';
import { addTrackedApplication, getStoredProfile, updateApplicationStatus } from '../../lib/profileStorage';
import { useStoredApplications } from '../../lib/useStoredApplications';
import { StatusMenu } from '../ui/status-menu';
import { Button } from '../ui/button';
import { useToast } from '../ui/toast';
import { STATUS_CONFIG, type ApplicationStatus } from '../../types/tracker';

export function LocalJobActions({ job, hasDescription, onFetched }: {
  job: Job;
  hasDescription: boolean;
  onFetched: () => void;
}) {
  const [apps, refresh] = useStoredApplications();
  const [busy, setBusy] = useState<'evaluate' | 'fetch' | null>(null);
  const toast = useToast();
  const tracked = apps.find((a) => a.id === job.id);

  const stage = (status: ApplicationStatus) => {
    if (tracked) updateApplicationStatus(job.id, status);
    else addTrackedApplication({ id: job.id, company: job.company, title: job.title, url: job.url, location: job.location || undefined, status });
    refresh();
    toast(`Moved to ${STATUS_CONFIG[status].label}`, 'success');
  };

  const evaluate = async () => {
    setBusy('evaluate');
    try {
      await saas().evaluate({ jobs: [{ id: job.id }], profile: getStoredProfile() });
      toast('Evaluating against your resume. The score lands on this posting when it finishes.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not start the evaluation', 'error');
    } finally {
      setBusy(null);
    }
  };

  const fetchDescription = async () => {
    setBusy('fetch');
    try {
      await post(`/api/jobs/${job.id}/fetch-description`);
      onFetched();
      toast('Description fetched', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not fetch the description', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {tracked ? (
        <StatusMenu size="md" value={tracked.status} onChange={stage} label={`Stage of ${job.title} at ${job.company}`} />
      ) : (
        <Button variant="secondary" size="lg" onClick={() => stage('SAVED')}>
          <Bookmark />
          Save to pipeline
        </Button>
      )}
      <Button variant="secondary" size="lg" disabled={busy !== null} onClick={evaluate}>
        <Sparkles className={busy === 'evaluate' ? 'animate-pulse' : ''} />
        {busy === 'evaluate' ? 'Queueing' : 'Evaluate with AI'}
      </Button>
      {!hasDescription && (
        <Button variant="secondary" size="lg" disabled={busy !== null} onClick={fetchDescription}>
          <Download className={busy === 'fetch' ? 'animate-pulse' : ''} />
          {busy === 'fetch' ? 'Fetching' : 'Fetch description'}
        </Button>
      )}
    </div>
  );
}
