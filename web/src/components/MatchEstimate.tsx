import { VERDICT_LABEL, VERDICT_PILL, score100, type JobEvaluation } from '../lib/evaluations';
import { estimateText, labelOf, rowSkills, TINT, type Estimate } from '../lib/matchEstimate';
import { cn } from '../lib/utils';

/** The one score a job shows: the AI score with its verdict when there is one, else the estimate ("Good match · 68", marked est.). */
export function ScoreBadge({ evaluation, estimate }: { evaluation?: JobEvaluation; estimate?: Estimate }) {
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
      <span className="text-[10px] font-normal uppercase text-muted-foreground">est.</span>
    </span>
  );
}

/** One truncated row line: "You have: Python, FastAPI · Missing: LangChain". */
export function RowSkills({ estimate }: { estimate?: Estimate }) {
  const line = estimate && rowSkills(estimate);
  return line ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{line}</p> : null;
}
