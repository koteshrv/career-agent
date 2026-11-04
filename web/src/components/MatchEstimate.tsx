import { VERDICT_LABEL, VERDICT_PILL, score100, type JobEvaluation } from '../lib/evaluations';
import { estimateText, labelOf, TINT, type Estimate } from '../lib/matchEstimate';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '../lib/utils';
import { useAuth } from '../context/AuthContext';

/** Signed out: a made-up number under a blur, so there is nothing real in the DOM to read. Hover or focus opens the sign-in prompt. */
export function LockedScore() {
  const loc = useLocation();
  return (
    <span className="group pointer-events-auto relative inline-flex">
      <button type="button" aria-label="Match score hidden. Sign in to see it." className="inline-flex h-5 items-center gap-1.5 rounded-full bg-muted px-2 font-medium tabular-nums text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <span aria-hidden="true" className="select-none blur-[5px]">Good match · 72</span>
      </button>
      <span role="tooltip" className="invisible absolute left-0 top-full z-30 mt-2 w-56 rounded-md border border-border-strong bg-card p-3 text-sm text-foreground opacity-0 shadow-md transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
        Sign in to see your match score
        <Link to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} className="mt-2 inline-flex h-8 items-center rounded-xs bg-foreground px-3 font-medium text-background">Sign in</Link>
      </span>
    </span>
  );
}

/** The one score a job shows: the AI score with its verdict when there is one, else the estimate ("Good match · 68", marked est.). */
export function ScoreBadge({ evaluation, estimate }: { evaluation?: JobEvaluation; estimate?: Estimate }) {
  const { session } = useAuth();
  if (!session) return <LockedScore />;
  if (evaluation) {
    return (
      <span className={cn('inline-flex h-5 items-center gap-1 rounded-full px-2 font-medium text-foreground', VERDICT_PILL[evaluation.verdict])} title={evaluation.reason || undefined}>
        <span className="tabular-nums">{score100(evaluation)}</span>
        {VERDICT_LABEL[evaluation.verdict]}
      </span>
    );
  }
  const text = estimate && estimateText(estimate);
  if (!estimate || !text) return null;
  return (
    <span className={cn('inline-flex h-5 items-center gap-1.5 rounded-full px-2 font-medium tabular-nums text-foreground', TINT[labelOf(estimate.match as number, estimate.match_label)])} title="Estimate from your skills, target roles and experience">
      {text}
    </span>
  );
}
