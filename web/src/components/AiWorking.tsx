import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { cn } from '../lib/utils';

interface Props {
  /** The narration, in order. Real status events: pass the events so far and `current` (the last). Otherwise the steps advance on a timer. */
  steps: string[];
  current?: number;
  /** Time hint such as "Usually 10-20 s"; shown with the elapsed seconds. */
  hint?: string;
  /** Text that has arrived so far (a streamed draft), shown under the steps with a caret. */
  text?: string;
  /** Milliseconds per step when `current` is not given. */
  stepMs?: number;
  className?: string;
}

/** The product's own mark (two chevrons) running: one calm "working" treatment for every slow AI call. Motion stops under prefers-reduced-motion. */
export function WorkingMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn('size-5 shrink-0 text-foreground', className)} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path className="ca-work ca-work-1" d="M4 5l7 7-7 7" />
      <path className="ca-work ca-work-2" d="M12 5l7 7-7 7" />
    </svg>
  );
}

export function AiWorking({ steps, current, hint, text, stepMs = 4500, className }: Props) {
  const [tick, setTick] = useState(0);
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (current !== undefined) return;
    const t = setInterval(() => setTick((n) => Math.min(n + 1, steps.length - 1)), stepMs);
    return () => clearInterval(t);
  }, [current, steps.length, stepMs]);
  const at = Math.min(current ?? tick, steps.length - 1);

  return (
    <div role="status" aria-live="polite" aria-busy="true" className={cn('space-y-3', className)}>
      <div className="flex items-center gap-2.5">
        <WorkingMark />
        <p className="ca-sweep-text text-sm font-medium text-foreground">{steps[at] ?? 'Working'}</p>
        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{secs}s{hint ? ` · ${hint}` : ''}</span>
      </div>
      {steps.length > 1 && (
        <ol className="space-y-1 border-l border-border pl-4 text-sm">
          {steps.map((s, i) => (
            <li key={s + i} className={cn('flex items-center gap-2', i < at ? 'text-muted-foreground' : i === at ? 'text-foreground' : 'text-muted-foreground/50')}>
              {i < at ? <Check className="size-3.5 text-success" aria-hidden="true" /> : <span aria-hidden="true" className={cn('size-1.5 rounded-full bg-current', i === at && 'motion-safe:animate-pulse')} />}
              <span className="sr-only">{i < at ? 'Done: ' : i === at ? 'Now: ' : 'Next: '}</span>{s}
            </li>
          ))}
        </ol>
      )}
      {text ? (
        <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground">{text}<span aria-hidden="true" className="ca-caret" /></p>
      ) : (
        <div aria-hidden="true" className="space-y-2 pt-1">
          {['w-2/3', 'w-full', 'w-5/6'].map((w) => <div key={w} className={cn('ca-shimmer h-3 rounded-sm bg-muted', w)} />)}
        </div>
      )}
    </div>
  );
}
