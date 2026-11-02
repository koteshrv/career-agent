import { cn } from '../lib/utils';

/** The mark: a disc cut in two along a bump-and-dent line. Violet is you, teal is the job, and they fit. Mid-tone colours, so it reads on light and dark without a tile. */
export function Mark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className={cn('shrink-0', className)}>
      <path d="M24 6A18 18 0 0 0 24 42V29.5A5.5 5.5 0 0 0 24 18.5Z" fill="#5B4BD6" />
      <path d="M26 6.11A18 18 0 0 1 26 41.89V31.23A7.5 7.5 0 0 0 26 16.77Z" fill="#17A58F" />
    </svg>
  );
}

export function Logo({ className, markSize = 24 }: { className?: string; markSize?: number }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-foreground', className)}>
      <Mark size={markSize} />
      <span className="text-[17px] font-medium tracking-[-0.02em] leading-none">
        CareerAgent
      </span>
    </span>
  );
}
