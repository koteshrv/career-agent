import { useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';

const KEY = 'careeragent-beta-banner-dismissed';
const read = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

/**
 * "Free beta" notice above the header. Always shown from sm up: it is how testers find the report form.
 * On a phone it can be dismissed (remembered here); the report form stays in the More menu.
 */
export function BetaBanner() {
  const [dismissed, setDismissed] = useState(read);
  return (
    <div role="region" aria-label="Free beta notice" className={`relative shrink-0 border-b border-border bg-muted text-foreground ${dismissed ? 'max-sm:hidden' : ''}`}>
      <p className="mx-auto w-full max-w-[1920px] text-balance py-1.5 pl-4 pr-12 text-xs sm:px-8 sm:text-center sm:text-sm">
        Beta · CareerAgent is new and everything is free. Found a bug or have an idea?{' '}
        <Link to="/report" className="font-medium underline underline-offset-4">Tell us</Link>.
      </p>
      <button
        type="button"
        aria-label="Dismiss the beta notice"
        onClick={() => {
          setDismissed(true);
          try {
            localStorage.setItem(KEY, '1');
          } catch {
            // private mode: it comes back next visit
          }
        }}
        className="absolute right-0 top-0 flex size-11 items-center justify-center text-muted-foreground hover:text-foreground sm:hidden"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
