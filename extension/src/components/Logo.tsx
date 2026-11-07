import React from 'react';

/** The CareerAgent mark (same as the website favicon): two chevrons, the first half-tone, on a white tile in both themes, like the website logo. */
export const Mark: React.FC<{ size?: number; className?: string; busy?: boolean }> = ({ size = 20, className = '', busy = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={`shrink-0 ${busy ? 'ca-busy' : ''} ${className}`}>
    <rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#fff" stroke="#000" strokeOpacity=".16" />
    <g fill="none" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" stroke="#111">
      <path d="M6.4 6.6 11.8 12l-5.4 5.4" strokeOpacity=".5" />
      <path d="M12.4 6.6 17.8 12l-5.4 5.4" />
    </g>
  </svg>
);

export const Logo: React.FC = () => (
  <span className="inline-flex items-center gap-2 text-foreground">
    <Mark />
    <span className="text-[15px] font-medium tracking-[-0.02em] leading-none text-muted-foreground">
      career<b className="font-semibold text-foreground">agent</b>.fyi
    </span>
  </span>
);
