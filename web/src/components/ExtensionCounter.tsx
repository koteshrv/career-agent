import useSWR from 'swr';
import { Puzzle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getExtensionStats } from '../lib/saas/client';
import { useExtensionInstallUrl } from '../lib/saas/hooks';
import { useExtensionStatus } from '../lib/useExtensionStatus';

/** Pipeline header stat: applications the extension submitted or tracked, this month and all time. */
export function ExtensionCounter() {
  const { session } = useAuth();
  const url = useExtensionInstallUrl();
  const { data } = useSWR(session ? 'v1/pipeline/extension-stats' : null, getExtensionStats, { revalidateOnFocus: true });
  const installed = useExtensionStatus();
  // Nothing until both answers are in, so the note never flashes; the install nudge is only for someone without the extension.
  if (!data || installed === null || (installed && data.total === 0)) return null;
  return (
    <div className="-mt-2 mb-5 flex items-center gap-2 text-sm text-muted-foreground" data-testid="extension-counter">
      <Puzzle className="size-4 shrink-0" aria-hidden="true" />
      {data.total > 0 ? (
        <span><strong className="font-semibold text-foreground tabular-nums">{data.month}</strong> applied from the extension this month · <span className="tabular-nums">{data.total}</span> all time</span>
      ) : (
        <span>Install the extension to autofill and track applications automatically. <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center underline underline-offset-4 hover:text-foreground sm:min-h-0">Get the extension</a></span>
      )}
    </div>
  );
}
