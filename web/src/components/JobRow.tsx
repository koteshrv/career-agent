import type { Job } from '../lib/api';
import { CompanyLogo } from './CompanyLogo';
import { formatFullDate } from '../lib/utils';
import { freshness, jobChips, locationSummary, requirementsLine, sourceCredit, hiddenReason } from '../lib/jobFacts';
import { Chip } from './ui/chip';
import { cn } from '../lib/utils';
import { ScoreBadge, RowSkills } from './MatchEstimate';
import type { Estimate } from '../lib/matchEstimate';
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
  /** The no-AI estimate. Its score is hidden once an AI score exists; its skills line stays. */
  estimate?: Estimate;
}

/** One posting as a scannable row: logo, title in the accent, company, location, age. The whole row selects; applying lives in the pane. */
export function JobRow({ job, selected, onSelect, href, evaluation, estimate }: JobRowProps) {
  const meta = job.structured_metadata;
  const location = locationSummary(job) ?? primaryLocation(job);
  const workplace = (job.workplace_type || meta?.remote_policy || '').toLowerCase();
  const posted = job.posted_at || job.created_at;
  const fresh = freshness(job);
  const chips = jobChips(job);
  const skills = [...new Set([...(meta?.tech_stack ?? []), ...(meta?.required_skills ?? [])])].slice(0, 4);
  const credit = sourceCredit(job);
  const summary = requirementsLine(job);
  const hidden = hiddenReason(job);
  const where = [location, workplace === 'remote' ? 'Remote' : workplace === 'hybrid' ? 'Hybrid' : null].filter((x, i, a) => x && a.findIndex((y) => y?.toLowerCase() === x.toLowerCase()) === i).join(' · ');

  return (
    <li className={cn('relative border-b border-border last:border-b-0', selected ? 'bg-muted' : 'hover:bg-muted/60')}>
      {selected && <span aria-hidden="true" className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full bg-primary" />}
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
        className="absolute inset-0 w-full cursor-pointer focus-visible:outline-offset-[-2px]"
      />
      <div className="pointer-events-none relative flex gap-3 px-4 py-3.5 sm:px-5">
        <CompanyLogo name={job.company} size={40} className="mt-0.5 shrink-0 rounded-xs" />
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-medium leading-snug text-primary-text line-clamp-2">{job.title}</h3>
          <p className="mt-0.5 truncate text-sm text-foreground">{job.company}</p>
          {where && <p className="truncate text-xs text-muted-foreground">{where}</p>}
          <p className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground" title={formatFullDate(posted)}>
            <ScoreBadge evaluation={evaluation} estimate={estimate} />
            <span>{fresh.posted ?? 'Recently'}</span>
            {fresh.checked && <span className="text-success">{fresh.checked}</span>}
            {credit && <span>{credit.text}</span>}
          </p>
          {chips.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {chips.map((c) => <Chip key={c.key} size="sm" tone={c.tone}>{c.label}</Chip>)}
            </div>
          )}
          {skills.length > 0 && <p className="mt-1.5 truncate text-xs text-muted-foreground">{skills.join(' · ')}</p>}
          {summary && <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{summary}</p>}
          {hidden && <p className="mt-1.5 text-xs text-muted-foreground">{hidden}</p>}
          <RowSkills estimate={estimate} />
        </div>
      </div>
    </li>
  );
}

export function JobRowSkeleton() {
  return (
    <li className="flex gap-3 border-b border-border px-5 py-3.5" aria-hidden="true">
      <div className="size-10 shrink-0 animate-pulse rounded-xs bg-muted" />
      <div className="flex-1">
        <div className="h-4 w-2/3 animate-pulse rounded-sm bg-muted" />
        <div className="mt-2 h-3.5 w-1/3 animate-pulse rounded-sm bg-muted" />
        <div className="mt-1.5 h-3 w-1/2 animate-pulse rounded-sm bg-muted" />
      </div>
    </li>
  );
}
