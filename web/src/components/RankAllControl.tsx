import { useEffect, useRef, useState } from 'react';
import { saas, type CandidatesResponse } from '../lib/saas/client';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  type RankAllStatus,
  rankAllProgressText,
  rankAllProgressPercent,
  type CountryRank,
} from '../lib/rankAll';

interface RankAllControlProps {
  mode?: CandidatesResponse['mode'];
  onReady: () => void;
  /** Reports whether every matching job is ranked, so the list header can show the dot. */
  onRanked?: (ranked: boolean) => void;
  /** The country filter when it is outside the profile's own scope: its on-demand ranking, name and the count the list shows. */
  country?: CountryRank;
  countryName?: string;
  total?: number;
  className?: string;
}

export function RankAllControl({ mode, onReady, onRanked, country, countryName, total, className }: RankAllControlProps) {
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
    if (status?.state !== 'running' && !status?.refreshing) return;

    let active = true;

    const poll = async () => {
      try {
        const next = await saas().rankAllStatus();
        if (!active) return;
        retryCountRef.current = 0;
        setStatus(next);
        if (next.state === 'ready' && !next.refreshing) {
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
  }, [status?.state, status?.refreshing, onReady]);

  const isExact = mode === 'exact' || mode === 'skill_overlap' || status?.state === 'ready';
  useEffect(() => { onRanked?.(isExact); }, [isExact, onRanked]);

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className ?? ''}`}>
      {country && country.state !== 'ready' && country.state !== 'running' ? (
        <span role="status" className="text-xs text-muted-foreground">
          {country.state === 'limit'
            ? `${countryName} is not ranked yet: ranking another country is a Pro feature. Showing ${(total ?? 0).toLocaleString()} from your top 10,000 ranked matches.`
            : `${countryName} could not be ranked just now. Showing ${(total ?? 0).toLocaleString()} from your top 10,000 ranked matches.`}
        </span>
      ) : country?.state === 'running' ? (
        <Progress label={`Ranking ${countryName}${country.progress?.scanned ? `: ${country.progress.scanned.toLocaleString()}${country.progress.total_estimate ? ` of ~${country.progress.total_estimate.toLocaleString()}` : ''} jobs` : ''}. Saved for next time.`} progress={country.progress} />
      ) : country ? (
        <span role="status" className="text-xs text-muted-foreground">
          {status?.scan === 'candidates' || status?.scan === 'basic'
            ? <>{countryName}: your best {status.scan === 'basic' ? '1,000' : '5,000'} matches, ranked. <Link to="/pricing" className="text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">Pro ranks every job</Link></>
            : `${countryName}: every job ranked`}
        </span>
      ) : status?.state === 'running' || status?.refreshing ? (
        <Progress label={status.refreshing ? `Updating your ranking${status.progress?.scanned ? `: ${status.progress.scanned.toLocaleString()}${status.progress.total_estimate ? ` of ~${status.progress.total_estimate.toLocaleString()}` : ''} jobs` : ''}` : rankAllProgressText(status.progress)} progress={status.progress} />
      ) : isExact ? (
        <span role="status" className="text-xs text-muted-foreground">
          {status?.scan === 'full'
            ? 'Ranked: every job in your location'
            : status?.scan === 'candidates' || status?.scan === 'basic'
              ? <>Ranked: your best {status.scan === 'basic' ? '1,000' : '5,000'} matches. <Link to="/pricing" className="text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground">Pro ranks every job</Link></>
              : 'Ranked: your best matches'}
        </span>
      ) : null}
    </div>
  );
}

function Progress({ label, progress }: { label: string; progress?: CountryRank['progress'] }) {
  const pct = rankAllProgressPercent(progress);
  return (
    <div className="w-full text-xs text-muted-foreground" role="status" aria-live="polite" title={label}>
      <div className="flex items-center justify-between gap-2 pb-1"><span className="truncate">{label}</span></div>
      <div className="h-0.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-primary transition-all duration-500 ease-out" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
