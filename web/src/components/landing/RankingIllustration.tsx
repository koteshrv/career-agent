import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles, RotateCcw, Check } from 'lucide-react';
import { ILLUSTRATION_JOBS } from '../../lib/rankingIllustrationData';
import { cn } from '../../lib/utils';

const ROW_HEIGHT = 36;

/**
 * Interactive illustration showing how default vector search stops at the closest ~1,000 candidates,
 * leaving high matches unranked, whereas CareerAgent's Pro "Rank everything" scores the entire pool
 * with deterministic estimates and surfaces the true top matches.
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
      aria-label="Illustration: Default 1,000-job search limit versus CareerAgent full ranking"
      className="mx-auto max-w-[980px] rounded-2xl border border-border bg-card p-4 sm:p-6 shadow-xs"
    >
      <figcaption className="sr-only">
        Illustration showing that standard search feeds evaluate only the nearest 1,000 vector results from a pool of
        100,000+ jobs, leaving top-scoring matches unranked. CareerAgent Pro Rank everything scores every filtered job
        deterministically, bringing the highest matches (e.g. Estimated 95, AI reviewed 92, Estimated 88) to the top.
      </figcaption>

      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3.5">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium text-foreground">
            Illustration
          </span>
          <span className="text-xs text-muted-foreground">
            Vector search limit vs. full-pool deterministic ranking
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!prefersReducedMotion && (
            <button
              type="button"
              onClick={handleReplay}
              aria-label="Replay ranking animation"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>Replay</span>
            </button>
          )}
          <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
            Sample candidate pool: ~300k jobs
          </span>
        </div>
      </div>

      {/* Comparison Grid */}
      <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
        {/* Left Column: Standard search feed */}
        <div className="flex flex-col justify-between rounded-xl border border-border bg-muted/30 p-4 sm:p-5">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="text-xs font-medium text-muted-foreground">Typical job board / Default feed</span>
                <h3 className="text-base font-semibold text-foreground">Closest ~1,000 search slice</h3>
              </div>
              <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
                Cut-off limit
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Evaluates only the first ~1,000 nearest vector neighbors from keyword and embedding queries.
            </p>

            {/* Visual Pool Container */}
            <div className="relative mt-4 h-[364px] rounded-lg border border-border/70 bg-card/60 p-2">
              {/* Highlighted Top 1,000 Slice Box */}
              <div
                className="absolute inset-x-2 top-2 rounded-md border border-border-strong bg-card p-1 shadow-2xs"
                style={{ height: 4 * ROW_HEIGHT + 24 }}
              >
                <div className="flex items-center justify-between border-b border-border px-2 pb-1 text-[11px] font-medium text-muted-foreground">
                  <span className="text-foreground">Closest ~1,000 by similarity</span>
                  <span className="tabular-nums">Top 50 avg: ~84</span>
                </div>
                <div className="pt-1 space-y-1">
                  {ILLUSTRATION_JOBS.slice(0, 4).map((job) => (
                    <div
                      key={job.id}
                      className="flex h-7 items-center justify-between rounded px-2 text-xs hover:bg-muted/40"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden="true" />
                        <span className="truncate text-foreground font-normal">{job.title}</span>
                        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">· {job.company}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="h-1.5 w-12 overflow-hidden rounded-full bg-muted sm:w-16">
                          <div className="h-full bg-muted-foreground/40" style={{ width: `${job.score}%` }} />
                        </div>
                        <span className="inline-flex h-5 items-center rounded-full bg-secondary px-2 text-[11px] font-normal tabular-nums text-foreground">
                          est. {job.score}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Cut-off Divider */}
              <div
                className="absolute inset-x-2 flex items-center justify-center"
                style={{ top: 4 * ROW_HEIGHT + 32 }}
              >
                <div className="h-px w-full border-t border-dashed border-border-strong" />
                <span className="absolute rounded border border-border bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                  Vector cut-off (~1,000 jobs)
                </span>
              </div>

              {/* Lower Pool: Left unranked */}
              <div
                className="absolute inset-x-2 space-y-1"
                style={{ top: 4 * ROW_HEIGHT + 58 }}
              >
                {ILLUSTRATION_JOBS.slice(4).map((job) => {
                  const isHiddenGem = job.score >= 88;
                  return (
                    <div
                      key={job.id}
                      className={cn(
                        'flex h-7 items-center justify-between rounded px-2 text-xs transition-colors',
                        isHiddenGem
                          ? 'border border-dashed border-border-strong bg-card/80'
                          : 'opacity-40'
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            isHiddenGem ? 'bg-dot-green' : 'bg-muted-foreground/40'
                          )}
                          aria-hidden="true"
                        />
                        <span className={cn('truncate font-normal', isHiddenGem ? 'text-foreground' : 'text-muted-foreground')}>
                          {job.title}
                        </span>
                        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">· {job.company}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {isHiddenGem ? (
                          <span className="inline-flex h-5 items-center gap-1 rounded-full border border-border bg-tint-yellow/40 px-2 text-[10px] font-medium text-foreground">
                            <span>Unranked</span>
                            <span className="tabular-nums">({job.score})</span>
                          </span>
                        ) : (
                          <span className="text-[10px] text-muted-foreground/60">Unranked</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Top-matching roles that sit outside the first 1,000 vector neighbors are never evaluated in standard feeds.
          </p>
        </div>

        {/* Right Column: CareerAgent Rank everything (Pro) */}
        <div className="relative flex flex-col justify-between rounded-xl border border-border-strong bg-card p-4 sm:p-5 shadow-xs">
          <div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full bg-tint-lavender px-2 py-0.5 text-[11px] font-semibold text-foreground">
                    Pro
                  </span>
                  <span className="text-xs font-medium text-foreground">Rank everything</span>
                </div>
                <h3 className="text-base font-semibold text-foreground mt-0.5">Full filtered pool ranked</h3>
              </div>
              <span className="rounded-full bg-tint-green/80 px-2 py-0.5 text-[11px] font-medium text-foreground">
                All 100k–300k jobs
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Scores every candidate job passing your filters deterministically. The best matches rise to the top.
            </p>

            {/* Visual Re-sorting Container */}
            <div className="relative mt-4 h-[364px] rounded-lg border border-border bg-muted/20 p-2 overflow-hidden">
              {/* Status Header above the list */}
              <div className="mb-2 flex items-center justify-between border-b border-border pb-1.5 text-[11px]">
                <span className="font-medium text-foreground">
                  {isRanked ? 'Deterministic ranking across full index' : 'Evaluating candidate pool...'}
                </span>
                {isRanked ? (
                  <span className="inline-flex items-center gap-1 font-medium text-success text-[11px]">
                    <Check className="size-3" aria-hidden="true" />
                    Top 50 avg: ~99.6
                  </span>
                ) : (
                  <span className="text-muted-foreground animate-pulse text-[11px]">Scoring all jobs</span>
                )}
              </div>

              {/* The Re-sorting Pool Rows */}
              <div className="relative h-[324px]">
                {ILLUSTRATION_JOBS.map((job) => {
                  const currentIdx = isRanked ? job.sortedIdx : job.initialIdx;
                  const isTopMatch = job.sortedIdx <= 2;
                  const y = currentIdx * ROW_HEIGHT;

                  return (
                    <div
                      key={job.id}
                      className={cn(
                        'absolute inset-x-0 h-8 rounded-md px-2.5 flex items-center justify-between text-xs transition-all',
                        isRanked && isTopMatch
                          ? 'border border-border-strong bg-card shadow-2xs font-medium'
                          : isRanked && job.sortedIdx <= 4
                            ? 'border border-border/80 bg-card/80 text-foreground'
                            : 'border border-transparent bg-muted/40 text-muted-foreground'
                      )}
                      style={{
                        transform: `translateY(${y}px)`,
                        transition: prefersReducedMotion
                          ? 'none'
                          : 'transform 750ms cubic-bezier(0.16, 1, 0.3, 1), background-color 300ms ease, border-color 300ms ease',
                        transitionDelay: prefersReducedMotion ? '0ms' : `${(job.initialIdx % 5) * 35}ms`,
                      }}
                    >
                      {/* Left: Indicator dot & title */}
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            job.score >= 90
                              ? 'bg-dot-green'
                              : job.score >= 80
                                ? 'bg-dot-lavender'
                                : 'bg-muted-foreground/50'
                          )}
                          aria-hidden="true"
                        />
                        <span className={cn('truncate', isTopMatch && isRanked ? 'text-foreground font-medium' : 'text-foreground')}>
                          {job.title}
                        </span>
                        <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">· {job.company}</span>
                      </div>

                      {/* Right: Bar & Labelled score chip */}
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="h-1.5 w-12 overflow-hidden rounded-full bg-muted sm:w-16">
                          <div
                            className={cn(
                              'h-full transition-all duration-500',
                              job.score >= 90
                                ? 'bg-dot-green'
                                : job.score >= 80
                                  ? 'bg-dot-lavender'
                                  : 'bg-muted-foreground/40'
                            )}
                            style={{ width: `${job.score}%` }}
                          />
                        </div>

                        {/* Labelled Score Chips */}
                        {isRanked ? (
                          job.type === 'ai' ? (
                            <span
                              className="inline-flex h-5 items-center gap-1 rounded-full bg-tint-lavender px-2 text-[11px] font-medium text-foreground"
                              title="AI reviewed: read against full job description"
                            >
                              <Sparkles className="size-2.5 shrink-0 text-dot-lavender" aria-hidden="true" />
                              <span>AI reviewed</span>
                              <span className="font-semibold tabular-nums">{job.score}</span>
                            </span>
                          ) : (
                            <span
                              className={cn(
                                'inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-foreground',
                                job.score >= 85 ? 'bg-tint-green' : 'bg-secondary'
                              )}
                              title="Estimated: deterministic formula score"
                            >
                              <span className="text-muted-foreground">Estimated</span>
                              <span className="font-semibold tabular-nums">{job.score}</span>
                            </span>
                          )
                        ) : (
                          <span className="text-[10px] text-muted-foreground tabular-nums">
                            {job.initialIdx < 4 ? `est. ${job.score}` : 'Unranked'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Rank everything scores all 100k–300k jobs that pass your filters, promoting hidden high-fit roles to the top.
          </p>
        </div>
      </div>

      {/* Honest Methodology Footer */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3.5 text-xs text-muted-foreground">
        <p className="max-w-[62ch]">
          <strong className="font-medium text-foreground">Illustration:</strong> Exact ranking evaluates every job that
          passes your filters (Pro only). Scores are deterministic estimates unless individually reviewed by AI. No user
          data is fabricated.
        </p>
        <Link
          to="/methodology"
          className="inline-flex items-center gap-1 font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground"
        >
          See ranking methodology &rarr;
        </Link>
      </div>
    </figure>
  );
}
