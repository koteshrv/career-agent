import { cn } from '../lib/utils';

/** The mark: a lowercase single-storey "a", the first letter of "agent". The ring is you, the stem is the job, and the letter only closes where they meet. Mid-tone colours, so it reads on light and dark without a tile. */
export function Mark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className={cn('shrink-0', className)}>
      <circle cx="21" cy="25" r="12" fill="none" stroke="#5B4BD6" strokeWidth="6.5" />
      <rect x="33.5" y="9.75" width="6.5" height="30.5" rx="1" fill="#17A58F" />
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
