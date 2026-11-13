import { memo } from 'react';
import { useStoredApplications } from '../lib/useStoredApplications';
import { isApplied, trackedFor } from '../lib/applyFlow';
import type { Job } from '../lib/api';
import { EyeOff } from 'lucide-react';
import { CompanyLogo } from './CompanyLogo';
import { formatFullDate } from '../lib/utils';
import { freshness, locationSummary, sourceCredit, hiddenReason } from '../lib/jobFacts';
import { cn } from '../lib/utils';
import { SaveButton } from './SaveButton';
import { IconButton } from './ui/icon-button';
import { useToast } from './ui/toast';
import { addBlockedCompany } from '../lib/blockedCompanies';
import { ScoreBadge } from './MatchEstimate';
import { scoreReason, type Estimate } from '../lib/matchEstimate';
import type { JobEvaluation } from '../lib/evaluations';

export function primaryLocation(job: Job): string | null {
  if (!job.location || job.location.toLowerCase() === 'unknown') return null;
  return job.location.split(';')[0].trim();
}

interface JobRowProps {
  job: Job;
  selected: boolean;
  onSelect: (job: Job) => void;
  /** The posting's own URL, so open-in-new-tab and copy-link work. A plain click still calls onSelect. */
  href?: string;
  evaluation?: JobEvaluation;
  /** The estimate: the score shown when the job has no AI review. */
  estimate?: Estimate;
  /** Whether the user has a profile with skills or experience. */
  hasProfile?: boolean;
  /** Bulk selection: when onCheck is set the row shows a checkbox. */
  checked?: boolean;
  onCheck?: (job: Job, on: boolean) => void;
  /** Something is selected: every row shows its checkbox. */
  selecting?: boolean;
}

/** One posting as a scannable row: logo, title in the accent, company, location, age. The whole row selects; applying lives in the pane. */
export const JobRow = memo(function JobRow({ job, selected, onSelect, href, evaluation, estimate, hasProfile, checked, onCheck, selecting }: JobRowProps) {
  const toast = useToast();
  const meta = job.structured_metadata;
  const location = locationSummary(job) ?? primaryLocation(job);
  const workplace = (job.workplace_type || meta?.remote_policy || '').toLowerCase();
  const posted = job.posted_at || job.created_at;
  const fresh = freshness(job);
  const credit = sourceCredit(job);
  const hidden = hiddenReason(job);
  const [apps] = useStoredApplications();
  const applied = isApplied(trackedFor(apps, job));
  const where = [location, workplace === 'remote' ? 'Remote' : workplace === 'hybrid' ? 'Hybrid' : null].filter((x, i, a) => x && a.findIndex((y) => y?.toLowerCase() === x.toLowerCase()) === i).join(' · ');
  // One score and one line why, only once a resume exists to score against.
  const reason = hasProfile ? scoreReason(evaluation?.reason, estimate) : null;

  return (
    <li className={cn('group relative border-b border-border last:border-b-0 [content-visibility:auto] [contain-intrinsic-size:auto_140px]', selected ? 'bg-muted' : 'hover:bg-muted/60')}>
      {selected && <span aria-hidden="true" className="absolute left-0 top-4 bottom-4 w-[3px] rounded-full bg-primary" />}
      <a
        href={href}
        onClick={(e) => {
          // Modified clicks (new tab, new window, download) keep the browser's own behaviour.
          if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          onSelect(job);
        }}
        aria-current={selected ? 'true' : undefined}
        aria-label={`${job.title} at ${job.company}${location ? `, ${location}` : ''}`}
        className="absolute inset-0 w-full cursor-pointer rounded-xs focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-foreground"
      />
      <div className="pointer-events-none relative flex gap-4 px-5 py-5 sm:px-6">
        {onCheck && (
          <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onCheck(job, e.target.checked)}
            aria-label={`Select ${job.title} at ${job.company}`}
            className={cn('pointer-events-auto relative z-10 -mr-2 mt-3 size-4 shrink-0 cursor-pointer accent-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100', selecting ? 'opacity-100' : 'opacity-0')} />
        )}
        <CompanyLogo name={job.company} size={40} className="mt-0.5 shrink-0 rounded-xs" />
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-medium leading-snug text-primary-text line-clamp-2 pr-8">{job.title}</h3>
          <p className="mt-2 truncate text-sm text-foreground">{job.company}</p>
          {where && <p className="mt-2 truncate text-xs text-muted-foreground">{where}</p>}
          {reason && <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground" title={reason}>{reason}</p>}
          <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" title={formatFullDate(posted)}>
            {hasProfile && <ScoreBadge evaluation={evaluation} estimate={estimate} />}
            {applied && <span className="rounded-full bg-tint-blue px-2 py-0.5 font-medium text-foreground">Applied</span>}
            <span>{fresh.posted ?? 'Recently'}</span>
            {fresh.checked && <span className="text-success">{fresh.checked}</span>}
            {credit && <span>{credit.text}</span>}
          </p>
          {hidden && <p className="mt-3 text-xs text-muted-foreground">{hidden}</p>}
          {job.signals?.length ? <p className="mt-2 truncate text-xs text-muted-foreground" title="Hints only. We never hide or rank down a listing for these.">{job.signals.map((s) => s.text).join(' · ')}</p> : null}
        </div>
      </div>
      <div className="absolute right-3 top-3 z-10 flex items-center gap-0.5 pointer-events-auto">
        <IconButton
          label={`Hide postings from ${job.company}`}
          size="sm"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            addBlockedCompany(job.company);
            toast(`Hidden postings from ${job.company}`, 'info');
          }}
          className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 focus-visible:opacity-100 text-muted-foreground hover:text-foreground"
        >
          <EyeOff className="size-4" />
        </IconButton>
        <SaveButton job={job} />
      </div>
    </li>
  );
});

export function JobRowSkeleton() {
  return (
    <li className="flex gap-3 border-b border-border px-5 py-3.5" aria-hidden="true">
      <div className="size-10 shrink-0 animate-pulse motion-reduce:animate-none rounded-xs bg-muted" />
      <div className="flex-1">
        <div className="h-4 w-2/3 animate-pulse motion-reduce:animate-none rounded-sm bg-muted" />
        <div className="mt-2 h-3.5 w-1/3 animate-pulse motion-reduce:animate-none rounded-sm bg-muted" />
        <div className="mt-1.5 h-3 w-1/2 animate-pulse motion-reduce:animate-none rounded-sm bg-muted" />
      </div>
    </li>
  );
}
