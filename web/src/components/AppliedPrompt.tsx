import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Job } from '../lib/api';
import { APPLIED_TOAST, markApplied, shouldAskApplied } from '../lib/applyFlow';
import { Button } from './ui/button';
import { useToast } from './ui/toast';

/**
 * Back from the employer's site (tab becomes visible again, window regains focus after blur, or the app was reloaded
 * meanwhile), ask once per job whether they applied. Yes moves it to Applied, the same as the I applied button.
 */
export function AppliedPrompt({ job }: { job: Job }) {
  const [show, setShow] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let left = false;
    const check = () => {
      if (document.visibilityState === 'visible' && shouldAskApplied(job)) setShow(true);
    };
    const onLeave = () => { left = true; };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') left = true;
      else if (document.visibilityState === 'visible') {
        left = false;
        check();
      }
    };
    const onFocus = () => {
      if (!left) return;
      left = false;
      check();
    };
    check();
    window.addEventListener('blur', onLeave);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // By id (the pane keys this by job): the posting object is refetched on focus (SWR), and that must not re-run the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id]);

  if (!show) return null;
  const yes = () => {
    markApplied(job);
    setShow(false);
    toast(APPLIED_TOAST, 'success');
  };

  return (
    <section
      aria-labelledby="applied-prompt-title"
      className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-sm rounded-md border border-border-strong bg-card p-4 shadow-md lg:inset-x-auto lg:right-6 lg:bottom-6"
    >
      <div className="flex items-start gap-2">
        <h2 id="applied-prompt-title" className="min-w-0 flex-1 text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          Did you apply to {job.title}?
        </h2>
        <button type="button" onClick={() => setShow(false)} aria-label="Dismiss" className="relative hit -mr-1 -mt-1 p-1 text-muted-foreground hover:text-foreground cursor-pointer">
          <X className="size-4" />
        </button>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">Yes moves it to Applied in your pipeline, with a follow-up reminder.</p>
      <div className="mt-3 flex gap-2">
        <Button size="sm" variant="primary" onClick={yes}>Yes, I applied</Button>
        <Button size="sm" onClick={() => setShow(false)}>Not yet</Button>
      </div>
    </section>
  );
}
