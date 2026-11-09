import { cn } from '../lib/utils';
import { getEvidenceConfidence } from '../lib/evidenceConfidence';
import type { JobEvaluation } from '../lib/evaluations';
import type { Estimate } from '../lib/matchEstimate';

export function EvidenceTag({
  evaluation,
  estimate,
  className,
}: {
  evaluation?: JobEvaluation | null;
  estimate?: Estimate | null;
  className?: string;
}) {
  const info = getEvidenceConfidence(evaluation, estimate);

  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded-full border px-2 text-[11px] font-normal leading-none tracking-tight whitespace-nowrap',
        info.level === 'strong' && 'border-border-strong/70 bg-muted/80 text-foreground',
        info.level === 'partial' && 'border-border bg-muted/40 text-muted-foreground',
        info.level === 'thin' && 'border-border/60 bg-muted/20 text-muted-foreground/80',
        className
      )}
      title={info.detail}
    >
      {info.label}
    </span>
  );
}
