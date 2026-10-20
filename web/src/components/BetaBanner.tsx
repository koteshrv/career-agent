import { useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';

const KEY = 'careeragent_beta_banner_dismissed';

/** Slim "free beta" notice above the header; dismissal is remembered in this browser. */
export function BetaBanner() {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(KEY) !== '1'; } catch { return true; }
  });
  if (!open) return null;
  const dismiss = () => {
    setOpen(false);
    try { localStorage.setItem(KEY, '1'); } catch { /* storage blocked: the banner returns next visit */ }
  };
  return (
    <div role="region" aria-label="Free beta notice" className="shrink-0 border-b border-border bg-muted text-foreground">
      <div className="mx-auto flex w-full max-w-[1920px] items-start gap-3 px-4 py-1.5 text-xs sm:px-8 sm:text-sm">
        <p className="flex-1">
          Free beta: every feature is free while we test. Found a problem?{' '}
          <Link to="/report" className="font-medium underline underline-offset-4">Tell us</Link>.
        </p>
        <button type="button" onClick={dismiss} aria-label="Dismiss the free beta notice" className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-xs text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
