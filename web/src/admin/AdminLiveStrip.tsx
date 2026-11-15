import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminLive, type AdminLive } from './api';
import { Pill, Time, errText, num } from './AdminKit';
import { Button } from '../components/ui/button';

export function AdminLiveStrip() {
  const [windowMin, setWindowMin] = useState<5 | 30 | 60>(5);
  const [data, setData] = useState<AdminLive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [showUsers, setShowUsers] = useState(false);

  const load = useCallback(async (win: 5 | 30 | 60) => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminLive(win);
      setData(res);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(windowMin);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load(windowMin);
      }
    }, 15_000);
    return () => clearInterval(interval);
  }, [load, windowMin]);

  return (
    <section aria-label="Live now" className="mb-6 rounded-md border border-border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
            </span>
            <span className="text-sm font-semibold text-foreground">Live now</span>
          </div>

          <div className="flex items-center gap-1 rounded-xs bg-muted p-0.5 text-xs">
            {([5, 30, 60] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWindowMin(w)}
                className={`rounded-xs px-2 py-0.5 font-medium transition-colors ${
                  windowMin === w
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {w}m
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-4 text-sm">
          {error ? (
            <span className="text-xs text-muted-foreground">Live metrics: {error}</span>
          ) : (
            <>
              <div className="flex items-baseline gap-1.5">
                <span className="text-xs text-muted-foreground">Active users:</span>
                <span className="font-semibold tabular-nums text-foreground">
                  {data ? num(data.active_users) : busy ? '…' : '-'}
                </span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-xs text-muted-foreground">Sessions:</span>
                <span className="font-semibold tabular-nums text-foreground">
                  {data ? num(data.signed_in_sessions) : busy ? '…' : '-'}
                </span>
              </div>
              {data && data.users && data.users.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowUsers((s) => !s)}
                  className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                >
                  {showUsers ? 'Hide list' : `Show users (${data.users.length})`}
                </button>
              )}
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => void load(windowMin)}
            loading={busy}
          >
            Refresh
          </Button>
        </div>
      </div>

      {showUsers && data && data.users && data.users.length > 0 && (
        <div className="mt-3 max-h-60 overflow-y-auto overflow-x-auto rounded border border-border">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-muted text-muted-foreground">
              <tr>
                <th className="px-2.5 py-1.5 font-medium">User</th>
                <th className="px-2.5 py-1.5 font-medium">Last seen</th>
                <th className="px-2.5 py-1.5 font-medium">Last event</th>
                <th className="px-2.5 py-1.5 font-medium">Event time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.users.map((u) => (
                <tr key={u.id} className="hover:bg-muted/50">
                  <td className="px-2.5 py-1">
                    <Link to={`/users/${u.id}`} className="underline underline-offset-4">
                      {u.email || u.id}
                    </Link>
                  </td>
                  <td className="px-2.5 py-1 text-muted-foreground">
                    <Time at={u.last_seen_at} />
                  </td>
                  <td className="px-2.5 py-1">
                    {u.last_event ? <Pill tone="ok">{u.last_event}</Pill> : '-'}
                  </td>
                  <td className="px-2.5 py-1 text-muted-foreground">
                    {u.last_event_at ? <Time at={u.last_event_at} /> : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
