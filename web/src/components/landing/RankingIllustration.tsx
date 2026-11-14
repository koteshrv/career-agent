import { useEffect, useRef, useState } from 'react';
import { Sparkles, RotateCcw, Check } from 'lucide-react';
import { ILLUSTRATION_JOBS } from '../../lib/rankingIllustrationData';
import { cn } from '../../lib/utils';

const ROW_HEIGHT = 36;

/**
 * Sample jobs re-sorting by match score: Free ranks the best 1,000 matches, Plus 5,000, Pro every job in the user's location.
 *
 * Respects prefers-reduced-motion: renders static sorted state without animation.
 * Triggers re-sort animation once when scrolled into view using IntersectionObserver.
 */
export function RankingIllustration() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const [isRanked, setIsRanked] = useState(() => prefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => {
      setPrefersReducedMotion(media.matches);
      if (media.matches) setIsRanked(true);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (prefersReducedMotion) {
      setIsRanked(true);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry.isIntersecting) {
          const timer = setTimeout(() => {
            setIsRanked(true);
          }, 200);
          observer.disconnect();
          return () => clearTimeout(timer);
        }
      },
      { threshold: 0.25 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [prefersReducedMotion]);

  const handleReplay = () => {
    if (prefersReducedMotion) return;
    setIsRanked(false);
    setTimeout(() => {
      setIsRanked(true);
    }, 150);
  };

  return (
    <figure
      ref={containerRef}
      role="region"
      aria-label="Illustration: your jobs sorted by how well they match your resume"
      className="mx-auto max-w-[680px] rounded-2xl border border-border bg-card p-4 sm:p-6 shadow-xs"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground">Your best matches, first</h3>
          <p className="text-xs text-muted-foreground">Sample jobs. Every one gets a score against your resume.</p>
        </div>
        {!prefersReducedMotion && (
          <button
            type="button"
            onClick={handleReplay}
            aria-label="Replay ranking animation"
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>Replay</span>
          </button>
        )}
      </div>

      <div className="relative mt-4 rounded-lg border border-border bg-muted/20 p-2">
        <div className="mb-2 flex items-center justify-between border-b border-border pb-1.5 text-[11px]">
          <span className="font-medium text-foreground">{isRanked ? 'Ranked for you' : 'Scoring your jobs'}</span>
          {isRanked ? (
            <span className="inline-flex items-center gap-1 font-medium text-success">
              <Check className="size-3" aria-hidden="true" />
              Sorted by match
            </span>
          ) : (
            <span className="animate-pulse text-muted-foreground">Scoring</span>
          )}
        </div>

        <div className="relative" style={{ height: ILLUSTRATION_JOBS.length * ROW_HEIGHT }}>
          {ILLUSTRATION_JOBS.map((job) => {
            const currentIdx = isRanked ? job.sortedIdx : job.initialIdx;
            const isTopMatch = job.sortedIdx <= 2;
            return (
              <div
                key={job.id}
                className={cn(
                  'absolute inset-x-0 flex h-8 items-center justify-between rounded-md px-2.5 text-xs transition-all',
                  isRanked && isTopMatch
                    ? 'border border-border-strong bg-card font-medium shadow-2xs'
                    : 'border border-transparent bg-muted/40'
                )}
                style={{
                  transform: `translateY(${currentIdx * ROW_HEIGHT}px)`,
                  transition: prefersReducedMotion
                    ? 'none'
                    : 'transform 750ms cubic-bezier(0.16, 1, 0.3, 1), background-color 300ms ease, border-color 300ms ease',
                  transitionDelay: prefersReducedMotion ? '0ms' : `${(job.initialIdx % 5) * 35}ms`,
                }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn('size-1.5 shrink-0 rounded-full', job.score >= 90 ? 'bg-dot-green' : job.score >= 80 ? 'bg-dot-lavender' : 'bg-muted-foreground/50')}
                    aria-hidden="true"
                  />
                  <span className="truncate text-foreground">{job.title}</span>
                  <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">{job.company}</span>
                </div>
                {job.type === 'ai' && isRanked ? (
                  <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-tint-lavender px-2 text-[11px] font-medium text-foreground" title="Read by AI against the full job description">
                    <Sparkles className="size-2.5 shrink-0 text-dot-lavender" aria-hidden="true" />
                    AI reviewed <span className="font-semibold tabular-nums">{job.score}</span>
                  </span>
                ) : (
                  <span className={cn('inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium tabular-nums text-foreground', isRanked && job.score >= 85 ? 'bg-tint-green' : 'bg-secondary')}>
                    {job.score}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <figcaption className="mt-4 grid gap-1.5 text-sm text-muted-foreground">
        <p><span className="font-medium text-foreground">Free:</span> your best 1,000 matches, ranked.</p>
        <p><span className="font-medium text-foreground">Plus:</span> your best 5,000 matches, ranked.</p>
        <p><span className="font-medium text-foreground">Pro:</span> every job in your location, ranked. No cap.</p>
      </figcaption>
    </figure>
  );
}
