import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminLive, type AdminLive } from './api';
import { Pill, Time, errText, num, useOnTick } from './AdminKit';
import { Button } from '../components/ui/button';

/** Who is active in the last 5/30/60 minutes: events and server-side facts (AI calls, saves, sign-ins) together, one row per user with what they did last. */
export function AdminLiveStrip() {
  const [windowMin, setWindowMin] = useState<5 | 30 | 60>(5);
  const [data, setData] = useState<AdminLive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [showUsers, setShowUsers] = useState(false);

  const load = useCallback(async (win: 5 | 30 | 60) => {
    setBusy(true);
    try {
      setData(await adminLive(win));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  // A new window is a new number: drop the old one so 5m never shows 60m's count while loading.
  useEffect(() => { setData(null); void load(windowMin); }, [load, windowMin]);
  useOnTick(() => { void load(windowMin); });

  const users = data?.users ?? [];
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
          <div className="flex items-center gap-1 rounded-xs bg-muted p-0.5 text-xs" role="group" aria-label="Window">
            {([5, 30, 60] as const).map((w) => (
              <button
                key={w} type="button" aria-pressed={windowMin === w} onClick={() => setWindowMin(w)}
                className={`rounded-xs px-2 py-0.5 font-medium transition-colors ${windowMin === w ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}
              >{w}m</button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-sm">
          {error ? (
            <span className="text-xs text-muted-foreground">Live metrics: {error}</span>
          ) : (
            <>
              <div className="flex items-baseline gap-1.5">
                <span className="text-xs text-muted-foreground" title="Distinct signed-in people who did something in the last window: a tracked event (search, view, save...), an AI call, a save, or a sign-in. One person counts once.">Active users in {windowMin}m:</span>
                <span className="font-semibold tabular-nums text-foreground">{data ? num(data.active_users) : busy ? '…' : '-'}</span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-xs text-muted-foreground" title="Sign-in sessions (one per browser/device login) that were used in the window. One person on two devices is two sessions but one active user.">Sessions:</span>
                <span className="font-semibold tabular-nums text-foreground">{data ? num(data.sessions) : busy ? '…' : '-'}</span>
              </div>
              {data?.by_source && (
                <span className="text-xs text-muted-foreground tabular-nums" title="Users seen in tracked events vs in server records (AI calls, saves, sign-ins); one person can be in both">
                  {data.by_source.events} from events · {data.by_source.server} from server
                </span>
              )}
              {users.length > 0 && (
                <button type="button" onClick={() => setShowUsers((s) => !s)} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                  {showUsers ? 'Hide list' : `Show users (${users.length})`}
                </button>
              )}
            </>
          )}
          <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => void load(windowMin)} loading={busy}>Refresh</Button>
        </div>
      </div>

      {showUsers && users.length > 0 && (
        <div className="mt-3 max-h-60 overflow-x-auto overflow-y-auto rounded border border-border">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-muted text-muted-foreground">
              <tr><th className="px-2.5 py-1.5 font-medium">User</th><th className="px-2.5 py-1.5 font-medium">Last did</th><th className="px-2.5 py-1.5 font-medium">When</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-muted/50">
                  <td className="px-2.5 py-1"><Link to={`/users/${u.id}`} className="underline underline-offset-4">{u.email || u.id}</Link></td>
                  <td className="px-2.5 py-1">{u.last_what ? <Pill tone="ok">{u.last_what}</Pill> : '-'}</td>
                  <td className="px-2.5 py-1 text-muted-foreground"><Time at={u.last_at} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
