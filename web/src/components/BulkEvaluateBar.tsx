import { Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import type { Job } from '../lib/api';
import { startRun, useEvaluationRun } from '../lib/evaluationRun';
import { getEvaluations } from '../lib/evaluations';
import { useCreditWeights } from '../lib/saas/hooks';

export const BULK_MAX = 20;

/** Shown while postings are ticked: count, select-all, clear, and one batch AI review of the ticked ones (already reviewed ones are skipped). */
export function BulkEvaluateBar({ picked, page, onPick, onClear }: { picked: Job[]; page: Job[]; onPick: (jobs: Job[]) => void; onClear: () => void }) {
  const run = useEvaluationRun();
  const weights = useCreditWeights();
  const busy = run.phase === 'collecting' || run.phase === 'evaluating';
  const done = getEvaluations();
  const todo = picked.filter((j) => !done[j.id]);
  const cost = todo.length === 1 ? weights.evaluate : weights.evaluate_bulk;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted/50 px-3 py-2 text-sm">
      <span className="text-muted-foreground" aria-live="polite">{picked.length} selected{picked.length >= BULK_MAX ? ` (max ${BULK_MAX})` : ''}</span>
      <button type="button" className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => onPick(page.slice(0, BULK_MAX))}>Select all on page</button>
      <button type="button" className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={onClear}>Clear</button>
      <Button size="sm" variant="secondary" className="ml-auto" loading={busy} disabled={!todo.length || busy}
        title={`Reads ${todo.length} postings against your profile for ${cost} credits`}
        onClick={() => void startRun(new URLSearchParams(), todo.length, todo, () => true).then(onClear)}>
        <Sparkles className="size-3.5" aria-hidden="true" />Evaluate selected
        <span className="text-xs text-muted-foreground">{cost} credits</span>
      </Button>
    </div>
  );
}
