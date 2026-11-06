import React from 'react';

/** The CareerAgent mark (same as the website favicon): two chevrons, the first half-tone, on a bordered tile. */
export const Mark: React.FC<{ size?: number; className?: string }> = ({ size = 20, className = '' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={`shrink-0 ${className}`}>
    <rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="hsl(var(--background))" stroke="hsl(var(--foreground))" strokeOpacity=".16" />
    <g fill="none" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" stroke="hsl(var(--foreground))">
      <path d="M6.4 6.6 11.8 12l-5.4 5.4" strokeOpacity=".5" />
      <path d="M12.4 6.6 17.8 12l-5.4 5.4" />
    </g>
  </svg>
);

export const Logo: React.FC = () => (
  <span className="inline-flex items-center gap-2 text-foreground">
    <Mark />
    <span className="text-[15px] font-medium tracking-[-0.02em] leading-none">
      careeragent<span className="text-muted-foreground">.fyi</span>
    </span>
  </span>
);
