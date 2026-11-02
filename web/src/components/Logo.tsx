import { cn } from '../lib/utils';

/** The mark: two chevrons on an ink tile, moving on. The trailing one is faint, the leading one is solid. They slide in once on load and nudge on hover (see .ca-c in index.css). */
export function Mark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={cn('shrink-0', className)}>
      <rect width="24" height="24" rx="6.5" fill="var(--ink)" />
      <g fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path className="ca-c ca-trail" d="M7.25 7.5 11.75 12l-4.5 4.5" stroke="var(--canvas)" />
        <path className="ca-c" d="M12.25 7.5 16.75 12l-4.5 4.5" stroke="var(--canvas)" />
      </g>
    </svg>
  );
}

export function Logo({ className, markSize = 24 }: { className?: string; markSize?: number }) {
  return (
    <span className={cn('ca-logo inline-flex items-center gap-2 text-foreground', className)}>
      <Mark size={markSize} />
      <span className="ca-word text-[19px] leading-none">CareerAgent</span>
    </span>
  );
}
