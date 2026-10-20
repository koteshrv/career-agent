import { Link } from 'react-router-dom';

/** "Free beta" notice above the header. Always shown during the beta: it is how testers find the report form. */
export function BetaBanner() {
  return (
    <div role="region" aria-label="Free beta notice" className="shrink-0 border-b border-border bg-muted text-foreground">
      <p className="mx-auto w-full max-w-[1920px] text-balance px-4 py-1.5 text-center text-xs sm:px-8 sm:text-sm">
        Beta · CareerAgent is new and everything is free while we test it. Found a bug or have an idea?{' '}
        <Link to="/report" className="font-medium underline underline-offset-4">Tell us</Link>.
      </p>
    </div>
  );
}
