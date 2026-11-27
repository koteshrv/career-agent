import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { formatRelativeTime } from '../../lib/utils';
import { needsSetup } from '../../lib/selfhost';
import { useSelfhostStatus } from './useSelfhost';

/** The crawler's state in the header: running, failed, or when jobs last refreshed. Opens Settings → Self-host (or the setup wizard on a fresh install). */
export function StatusChip() {
  const { data: s } = useSelfhostStatus();
  if (!s) return null;
  const fresh = needsSetup(s);
  const { state, last_run_at } = s.crawler;
  const label = fresh ? 'Set up' : state === 'running' ? 'Crawling' : state === 'error' ? 'Crawler error' : last_run_at ? `Updated ${formatRelativeTime(last_run_at)}` : 'Not crawled yet';
  return (
    <Link
      to={fresh ? '/setup' : '/settings#selfhost'}
      className="relative hit inline-flex h-8 items-center gap-2 rounded-xs border border-border-strong bg-card px-2.5 text-sm text-foreground transition-colors hover:bg-muted sm:px-3"
      title={fresh ? 'Finish setting up CareerAgent' : `${s.crawler.jobs_active} open jobs · ${s.crawler.boards_selected} boards`}
      aria-label={`Crawler: ${label}`}
    >
      <span aria-hidden className={cn('size-2 rounded-full', state === 'running' ? 'animate-pulse bg-foreground' : state === 'error' ? 'bg-destructive' : fresh ? 'bg-muted-foreground/60' : 'bg-foreground/40')} />
      <span className="hidden whitespace-nowrap sm:inline">{label}</span>
    </Link>
  );
}
