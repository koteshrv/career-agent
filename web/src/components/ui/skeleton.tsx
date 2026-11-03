import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';

// motion-safe: the pulse and spin are skipped for prefers-reduced-motion (the global rule in index.css also caps durations).
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('motion-safe:animate-pulse rounded-sm bg-muted', className)} />;
}

/** The one inline spinner: for buttons and one-line waits. */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden="true" className={cn('motion-safe:animate-spin text-primary-text', className)} />;
}

/** Placeholder for a page or panel that is still loading: a title bar and a few text lines. */
export function PageSkeleton({ label = 'Loading', lines = 5 }: { label?: string; lines?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="mx-auto w-full max-w-3xl space-y-3 p-6">
      <Skeleton className="h-6 w-1/3" />
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} className={cn('h-4', ['w-full', 'w-11/12', 'w-3/4', 'w-5/6', 'w-2/3'][i % 5])} />
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}
