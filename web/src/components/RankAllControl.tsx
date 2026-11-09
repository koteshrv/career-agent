import { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { saas, ApiError, type CandidatesResponse } from '../lib/saas/client';
import { useAuth } from '../context/AuthContext';
import { isPaidPlan } from '../lib/saas/limits';
import {
  type RankAllFilterInput,
  type RankAllStatus,
  toCandidateFilters,
  rankAllProgressText,
  rankAllProgressPercent,
  rankAllErrorMessage,
} from '../lib/rankAll';

const UPGRADE_REASON = 'Scores every job that passes your filters, not just the closest 1,000. Pro only.';

interface RankAllControlProps {
  filters: RankAllFilterInput;
  mode?: CandidatesResponse['mode'];
  onReady: () => void;
  className?: string;
}

export function RankAllControl({ filters, mode, onReady, className }: RankAllControlProps) {
  const { session } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<RankAllStatus | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rankedCount, setRankedCount] = useState<number | null>(null);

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

  // Check initial status on mount for paid users (resumes running poll if build in progress)
  useEffect(() => {
    if (!session || !isPaidPlan(session.subscription.plan)) return;
    let active = true;
    saas()
      .rankAllStatus()
      .then((st) => {
        if (!active) return;
        if (st.state === 'running') {
          setStatus(st);
        } else if (st.state === 'ready') {
          setStatus(st);
          if (typeof st.ranked === 'number') {
            setRankedCount(st.ranked);
          }
        }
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
          if (typeof next.ranked === 'number') {
            setRankedCount(next.ranked);
          }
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

  const handleClick = useCallback(async () => {
    setError(null);

    // Free users: open upgrade path with explanation line
    if (!session || !isPaidPlan(session.subscription.plan)) {
      navigate(`/pricing?reason=${encodeURIComponent(UPGRADE_REASON)}`);
      return;
    }

    setIsStarting(true);
    try {
      const candidateFilters = toCandidateFilters(filters);
      const res = await saas().rankAll(candidateFilters);
      if (mountedRef.current) {
        setStatus(res);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError) {
        if (err.status === 403 || err.code === 'upgrade_required') {
          navigate(`/pricing?reason=${encodeURIComponent(UPGRADE_REASON)}`);
          return;
        }
        // Handle 409 by resuming polling
        if (err.status === 409 || err.code === 'conflict' || err.code === 'build_in_progress') {
          setStatus({ state: 'running' });
          return;
        }
      }
      setError(rankAllErrorMessage(err));
    } finally {
      if (mountedRef.current) {
        setIsStarting(false);
      }
    }
  }, [filters, navigate, session]);

  const isExact = mode === 'exact' || status?.state === 'ready';

  return (
    <div className={`inline-flex flex-wrap items-center gap-1.5 ${className ?? ''}`}>
      {status?.state === 'running' ? (
        <div className="w-full space-y-1.5 rounded-md border border-border bg-card px-3.5 py-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <span>{rankAllProgressText(status.progress)}</span>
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
        <span
          role="status"
          className="inline-flex items-center gap-2 py-1 px-1.5 text-sm text-muted-foreground"
        >
          <span className="size-2 rounded-full bg-success shrink-0" aria-hidden="true" />
          <span>
            {typeof rankedCount === 'number' && rankedCount > 0 ? (
              <>
                All <strong className="font-medium text-foreground">{rankedCount.toLocaleString()}</strong> matching jobs ranked
              </>
            ) : (
              'All matching jobs ranked'
            )}
          </span>
        </span>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          disabled={isStarting}
          className="inline-flex min-h-[44px] sm:min-h-9 items-center gap-1.5 rounded-full border border-border/80 bg-card px-3.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground hover:border-border transition-colors cursor-pointer select-none disabled:pointer-events-none disabled:opacity-50"
          title="Score and order every job matching your filters"
        >
          {isStarting ? 'Starting ranking...' : 'Rank all matching jobs'}
        </button>
      )}

      {error && (
        <span role="alert" className="inline-flex min-h-[44px] sm:min-h-9 items-center gap-2 rounded-full border border-destructive/40 bg-destructive/5 px-3 py-1 text-xs text-destructive">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 items-center justify-center rounded-full hover:text-destructive/80 cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="size-3.5" />
          </button>
        </span>
      )}
    </div>
  );
}
