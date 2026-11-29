import { useEffect, useRef } from 'react';

const STEPS_MS = [5000, 10000, 20000];
export const POLL_MAX_MS = 10 * 60 * 1000;

/** Wait before poll number `step` (0-based): 5 s, 10 s, then 20 s. */
export const pollDelay = (step: number) => STEPS_MS[Math.min(step, STEPS_MS.length - 1)];

/**
 * Runs `tick` while `active`: 5 s, 10 s, then every 20 s; paused while the tab is hidden, an immediate tick when it
 * shows again (backoff restarts); gives up after `maxMs`. `tick` returning true stops it; a throw just backs off.
 */
export function usePoll(active: boolean, tick: () => Promise<boolean | void>, maxMs = POLL_MAX_MS) {
  const tickRef = useRef(tick);
  tickRef.current = tick;
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    let step = 0;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hidden = () => document.visibilityState === 'hidden';
    const schedule = () => {
      clearTimeout(timer);
      if (done || hidden() || Date.now() - started >= maxMs) return;
      timer = setTimeout(run, pollDelay(step++));
    };
    const run = async () => {
      try {
        if ((await tickRef.current()) === true) done = true;
      } catch { /* back off */ }
      schedule();
    };
    const onVisibility = () => {
      clearTimeout(timer);
      if (hidden() || done || Date.now() - started >= maxMs) return;
      step = 0;
      void run();
    };
    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return () => {
      done = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, maxMs]);
}
