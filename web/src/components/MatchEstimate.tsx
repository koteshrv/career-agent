import { Sparkles } from 'lucide-react';
import { AI_REVIEWED_LABEL, AI_REVIEWED_TITLE, VERDICT_LABEL, VERDICT_PILL, score100, type JobEvaluation } from '../lib/evaluations';
import { estimateText, labelOf, mutedEstimateText, ESTIMATED_TITLE, TINT, type Estimate } from '../lib/matchEstimate';
import { EvidenceTag } from './EvidenceTag';
import { cn } from '../lib/utils';

/** The score a job shows: the AI score with 'AI reviewed' marker and any estimate beside it, else 'Estimated match · 68'. */
export function ScoreBadge({
  evaluation,
  estimate,
  showEvidence = true,
}: {
  evaluation?: JobEvaluation;
  estimate?: Estimate;
  showEvidence?: boolean;
}) {
  if (evaluation) {
    const aiScore = score100(evaluation);
    const estText = mutedEstimateText(estimate);
    const titleText = evaluation.reason
      ? `${evaluation.reason} · ${AI_REVIEWED_TITLE}`
      : AI_REVIEWED_TITLE;

    return (
      <span className="inline-flex items-center gap-1.5">
        <span
          className={cn(
            'inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-xs font-normal text-foreground',
            VERDICT_PILL[evaluation.verdict]
          )}
          title={titleText}
        >
          <span className="inline-flex items-center gap-1" title={AI_REVIEWED_TITLE}>
            <Sparkles className="size-3 shrink-0" aria-hidden="true" />
            <span className="font-normal">{AI_REVIEWED_LABEL}</span>
            <span className="font-medium tabular-nums">{aiScore}</span>
            <span className="font-normal">{VERDICT_LABEL[evaluation.verdict]}</span>
          </span>
          {estText && (
            <span className="font-normal text-muted-foreground" title={ESTIMATED_TITLE}>
              · {estText}
            </span>
          )}
        </span>
        {showEvidence && <EvidenceTag evaluation={evaluation} estimate={estimate} />}
      </span>
    );
  }
  const text = estimate && estimateText(estimate);
  if (!estimate || !text) return null;
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-xs font-normal tabular-nums text-foreground',
        TINT[labelOf(estimate.match as number, estimate.match_label)]
      )}
      title={ESTIMATED_TITLE}
    >
      <span className="font-normal">{text}</span>
    </span>
  );
}

