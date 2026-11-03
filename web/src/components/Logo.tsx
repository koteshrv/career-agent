import { cn } from '../lib/utils';

/**
 * The mark (option A in logo-options/, pending owner sign-off; the previous chevron mark is kept in logo-options/old/):
 * a "C" with a forward chevron leaving its opening, on a brand-coloured tile that is the same in light and dark themes
 * (like the favicon). The chevron nudges forward on hover (see .ca-c in index.css).
 */
export function Mark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={cn('shrink-0', className)}>
      <rect width="24" height="24" rx="6.5" fill="#4338ca" />
      <g fill="none" stroke="#fff" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16.1 7.58A6.6 6.6 0 1 0 16.1 16.42" strokeWidth="2.8" />
        <path className="ca-c" d="M12.4 9.6 15.2 12l-2.8 2.4" strokeWidth="2.4" />
      </g>
    </svg>
  );
}

export function Logo({ className, markSize = 30 }: { className?: string; markSize?: number }) {
  return (
    <span className={cn('ca-logo inline-flex items-center gap-2.5 text-foreground', className)}>
      <Mark size={markSize} />
      <span className="text-[20px] font-semibold leading-none tracking-[-0.035em]">Career<span className="text-primary-text">Agent</span></span>
    </span>
  );
}
