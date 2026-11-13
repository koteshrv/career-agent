import { useEffect, useRef, useState } from 'react';
import { saas, type CandidatesResponse } from '../lib/saas/client';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  type RankAllStatus,
  rankAllProgressText,
  rankAllProgressPercent,
} from '../lib/rankAll';

interface RankAllControlProps {
  mode?: CandidatesResponse['mode'];
  onReady: () => void;
  /** Reports whether every matching job is ranked, so the list header can show the dot. */
  onRanked?: (ranked: boolean) => void;
  className?: string;
}

export function RankAllControl({ mode, onReady, onRanked, className }: RankAllControlProps) {
  const { session } = useAuth();
  const [status, setStatus] = useState<RankAllStatus | null>(null);

  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // Check initial status on mount for signed-in users (resumes running poll if build in progress)
  useEffect(() => {
    if (!session) return;
    let active = true;
    saas()
      .rankAllStatus()
      .then((st) => {
        if (!active) return;
        if (st.state !== 'idle') { setStatus(st); return; }
        // Nothing stored yet: queue the one-time scoring. It runs in the background and is idempotent.
        return saas().rankAll().then((res) => { if (active) setStatus(res); });
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [session]);

  // Polling loop when state is 'running': every 5s with backoff on errors
  useEffect(() => {
    if (status?.state !== 'running') return;

    let active = true;

    const poll = async () => {
      try {
        const next = await saas().rankAllStatus();
        if (!active) return;
        retryCountRef.current = 0;
        setStatus(next);
        if (next.state === 'ready') {
          onReady();
          return;
        }
        if (next.state === 'idle') {
          return;
        }
        timerRef.current = setTimeout(poll, 5000);
      } catch {
        if (!active) return;
        retryCountRef.current += 1;
        const delay = Math.min(30000, 5000 * Math.pow(2, retryCountRef.current - 1));
        timerRef.current = setTimeout(poll, delay);
      }
    };

    timerRef.current = setTimeout(poll, 5000);

    return () => {
      active = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [status?.state, onReady]);

  const isExact = mode === 'exact' || mode === 'skill_overlap' || status?.state === 'ready';
  useEffect(() => { onRanked?.(isExact); }, [isExact, onRanked]);

  return (
    <div className={`inline-flex flex-wrap items-center gap-1.5 ${className ?? ''}`}>
      {status?.state === 'running' ? (
        <div className="w-56 space-y-1.5 rounded-md border border-border bg-card px-3.5 py-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate" title={rankAllProgressText(status.progress)}>{rankAllProgressText(status.progress)}</span>
          </div>
          <div
            className="h-1 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={rankAllProgressPercent(status.progress)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full bg-primary transition-all duration-500 ease-out"
              style={{ width: `${rankAllProgressPercent(status.progress)}%` }}
            />
          </div>
        </div>
      ) : isExact ? (
        <span role="status" className="text-xs text-muted-foreground">
          {status?.scan === 'full'
            ? 'Ranked: every job in your location'
            : status?.scan === 'candidates'
              ? <>Ranked: your best 5,000 matches. <Link to="/pricing" className="text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">Pro ranks every job</Link></>
              : 'Ranked: your best matches'}
        </span>
      ) : null}
    </div>
  );
}
