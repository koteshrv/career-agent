import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminActivityFeed, type AdminActivityFeedItem } from './api';
import { Err, Pill, Table, Td, Time, errText } from './AdminKit';
import { Button } from '../components/ui/button';

const FILTER_TYPES = [
  { id: 'signup', label: 'Signups' },
  { id: 'login', label: 'Logins' },
  { id: 'search', label: 'Searches' },
  { id: 'job_view', label: 'Job views' },
  { id: 'apply_click', label: 'Applies' },
  { id: 'resume_build', label: 'Resumes' },
  { id: 'ai_call', label: 'AI calls' },
  { id: 'ai_fail', label: 'AI fails' },
  { id: 'out_of_credits', label: 'Out of credits' },
  { id: 'payment_ok', label: 'Payments' },
  { id: 'client_error', label: 'Client errors' },
  { id: 'api_error', label: 'API errors' },
] as const;

export function AdminActivityFeed() {
  const [types, setTypes] = useState<string[]>([]);
  const [items, setItems] = useState<AdminActivityFeedItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async (selectedTypes: string[], before?: string) => {
    if (before) {
      setLoadingMore(true);
    } else {
      setBusy(true);
    }
    setError(null);
    try {
      const res = await adminActivityFeed(selectedTypes, before);
      setItems((prev) => (before ? [...prev, ...(res.items || [])] : res.items || []));
      setNext(res.next || null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void load(types);
  }, [load, types]);

  // Infinite scroll observer
  useEffect(() => {
    if (!sentinelRef.current || !next || busy || loadingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && next && !busy && !loadingMore) {
          void load(types, next);
        }
      },
      { rootMargin: '300px' }
    );

    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [load, next, busy, loadingMore, types]);

  const toggleType = (t: string) => {
    setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  };

  const getTone = (type: string, status?: string | number | null) => {
    if (type === 'ai_fail' || type === 'client_error' || type === 'api_error' || type === 'out_of_credits') {
      return 'bad';
    }
    if (typeof status === 'number' && status >= 400) {
      return 'bad';
    }
    if (type === 'signup' || type === 'payment_ok' || type === 'apply_click') {
      return 'ok';
    }
    return 'muted';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter activity by type">
          <button
            type="button"
            aria-pressed={types.length === 0}
            onClick={() => setTypes([])}
            className={`h-7 cursor-pointer rounded-full border px-2.5 text-xs font-medium transition-colors ${
              types.length === 0
                ? 'border-foreground bg-foreground text-background'
                : 'border-border-strong text-muted-foreground hover:text-foreground'
            }`}
          >
            All
          </button>
          {FILTER_TYPES.map(({ id, label }) => {
            const active = types.includes(id);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleType(id)}
                className={`h-7 cursor-pointer rounded-full border px-2.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border-strong text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <Button
          size="sm"
          onClick={() => void load(types)}
          loading={busy && items.length === 0}
        >
          Refresh
        </Button>
      </div>

      <Err>{error}</Err>

      <Table head={['Time', 'User', 'Type', 'Summary', 'Status']}>
        {items.map((it, idx) => (
          <tr key={`${it.at}-${it.user_id || 'anon'}-${idx}`} className="hover:bg-muted/50">
            <Td className="text-muted-foreground">
              <Time at={it.at} />
            </Td>
            <Td>
              {it.user_id ? (
                <Link to={`/users/${it.user_id}`} className="underline underline-offset-4 font-mono text-xs">
                  {it.email || it.user_id.slice(0, 8)}
                </Link>
              ) : (
                <span className="text-xs text-muted-foreground">anonymous</span>
              )}
            </Td>
            <Td>
              <Pill tone={getTone(it.type, it.status)}>{it.type}</Pill>
            </Td>
            <Td className="max-w-md truncate !whitespace-normal text-xs text-foreground">
              {it.summary}
            </Td>
            <Td>
              {it.status !== null && it.status !== undefined ? (
                <span className={`font-mono text-xs ${typeof it.status === 'number' && it.status >= 400 ? 'text-destructive font-semibold' : 'text-muted-foreground'}`}>
                  {it.status}
                </span>
              ) : (
                <span className="text-muted-foreground">-</span>
              )}
            </Td>
          </tr>
        ))}
      </Table>

      {!busy && !error && items.length === 0 && (
        <p className="mt-4 text-sm text-muted-foreground">No activity recorded for this filter.</p>
      )}

      {/* Infinite scroll sentinel & manual fallback */}
      <div ref={sentinelRef} className="py-2 text-center">
        {next && (
          <Button
            size="sm"
            loading={loadingMore}
            onClick={() => void load(types, next)}
          >
            {loadingMore ? 'Loading older activity…' : 'Load older'}
          </Button>
        )}
      </div>
    </div>
  );
}
