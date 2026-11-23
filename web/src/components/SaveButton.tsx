import { Bookmark } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { Job } from '../lib/api';
import { isApplied, stageLabel, trackedFor } from '../lib/applyFlow';
import { addTrackedApplication, deleteTrackedApplication } from '../lib/profileStorage';
import { useStoredApplications } from '../lib/useStoredApplications';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { IconButton } from './ui/icon-button';
import { useToast } from './ui/toast';
import { useSignedInAction } from './auth/RequireAccount';
import { track } from '../lib/track';

/**
 * Save a posting to the pipeline's Saved stage. Filled when it is in the pipeline at any stage; clicking it removes
 * it only from Saved, and a later stage just opens the pipeline. The store is local-first, so the UI is optimistic.
 */
export function SaveButton({ job, variant = 'icon', className }: { job: Job; variant?: 'icon' | 'labelled'; className?: string }) {
  const [apps] = useStoredApplications();
  const toast = useToast();
  const navigate = useNavigate();
  const signedIn = useSignedInAction();
  const tracked = trackedFor(apps, job);
  const inPipeline = Boolean(tracked);
  const label = !tracked ? 'Save to your pipeline' : tracked.status === 'SAVED' ? 'Saved. Click to remove from your pipeline' : 'In your pipeline. Click to open';

  const toggle = () => signedIn(() => {
    if (tracked && tracked.status !== 'SAVED') return navigate('/pipeline');
    if (tracked) return deleteTrackedApplication(tracked.id);
    addTrackedApplication({ id: job.id, company: job.company, title: job.title, url: job.url, location: job.location || undefined, atsProvider: job.ats_provider, status: 'SAVED' });
    track('job_save', { job_id: job.id });
    toast('Saved to your pipeline', 'success', { label: 'View', onClick: () => navigate('/pipeline') });
  });

  if (variant === 'labelled') {
    return (
      <Button variant="secondary" size="lg" onClick={toggle} aria-pressed={inPipeline} title={label} className={className}>
        <Bookmark className={cn(inPipeline && 'fill-current')} />
        {tracked && isApplied(tracked) ? stageLabel(tracked) : inPipeline ? 'Saved' : 'Save'}
      </Button>
    );
  }
  return (
    <IconButton
      label={label}
      size="sm"
      aria-pressed={inPipeline}
      onClick={toggle}
      // Hover-capable screens show it on row hover or focus; touch screens and saved rows always show it.
      className={cn('relative z-10 pointer-events-auto', inPipeline ? 'text-primary-text' : '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 focus-visible:opacity-100', className)}
    >
      <Bookmark className={cn(inPipeline && 'fill-current')} />
    </IconButton>
  );
}
