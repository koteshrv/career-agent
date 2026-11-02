import { cn } from '../lib/utils';

/** The mark: two chevrons on an always-dark tile (same in light and dark themes, like the favicon), moving on. They slide in once on load and nudge on hover (see .ca-c in index.css). */
export function Mark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={cn('shrink-0', className)}>
      <rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#0b0b0b" stroke="rgba(255,255,255,.18)" />
      <g fill="none" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" stroke="#ffffff">
        <path className="ca-c ca-trail" style={{ '--o': 0.5 } as React.CSSProperties} d="M6.4 6.6 11.8 12l-5.4 5.4" />
        <path className="ca-c" d="M12.4 6.6 17.8 12l-5.4 5.4" />
      </g>
    </svg>
  );
}

export function Logo({ className, markSize = 30 }: { className?: string; markSize?: number }) {
  return (
    <span className={cn('ca-logo inline-flex items-center gap-2.5 text-foreground', className)}>
      <Mark size={markSize} />
      <span className="text-[20px] font-semibold leading-none tracking-[-0.035em]">CareerAgent</span>
    </span>
  );
}
