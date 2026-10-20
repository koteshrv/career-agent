import { Link } from 'react-router-dom';

/** "Free beta" notice above the header. Always shown during the beta: it is how testers find the report form. */
export function BetaBanner() {
  return (
    <div role="region" aria-label="Free beta notice" className="shrink-0 border-b border-border bg-muted text-foreground">
      <p className="mx-auto w-full max-w-[1920px] px-4 py-1.5 text-center text-xs sm:px-8 sm:text-sm">
        Free beta: every feature is free while we test. Found a problem?{' '}
        <Link to="/report" className="font-medium underline underline-offset-4">Tell us</Link>.
      </p>
    </div>
  );
}
