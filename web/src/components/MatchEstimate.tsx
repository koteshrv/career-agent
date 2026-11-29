import { Sparkles } from 'lucide-react';
import { AI_REVIEWED_TITLE, VERDICT_LABEL, VERDICT_PILL, score100, type JobEvaluation } from '../lib/evaluations';
import { clamp, labelOf, matchWord, ESTIMATED_TITLE, TINT, type Estimate } from '../lib/matchEstimate';
import { cn } from '../lib/utils';

/** ONE score per job: the AI's when it reviewed the job (sparkle, "98 Apply"), else the estimate ("84 Strong match"). */
export function ScoreBadge({ evaluation, estimate }: { evaluation?: JobEvaluation; estimate?: Estimate }) {
  if (evaluation) {
    return (
      <span className={cn('inline-flex h-5 items-center gap-1 rounded-full px-2 text-xs max-sm:text-[13px] font-normal text-foreground', VERDICT_PILL[evaluation.verdict])} title={AI_REVIEWED_TITLE}>
        <Sparkles className="size-3 shrink-0" aria-hidden="true" />
        <span className="font-medium tabular-nums">{score100(evaluation)}</span>
        <span>{VERDICT_LABEL[evaluation.verdict]}</span>
      </span>
    );
  }
  if (typeof estimate?.match !== 'number') return null;
  return (
    <span className={cn('inline-flex h-5 items-center gap-1 rounded-full px-2 text-xs max-sm:text-[13px] font-normal text-foreground', TINT[labelOf(estimate.match, estimate.match_label)])} title={ESTIMATED_TITLE}>
      <span className="font-medium tabular-nums">{clamp(estimate.match)}</span>
      <span>{matchWord(estimate.match, estimate.match_label)}</span>
    </span>
  );
}
