import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { PageSkeleton } from '../components/ui/skeleton';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { clearRefLink, redeemOnce, storeRefLink } from '../lib/referralLink';

type State =
  | { s: 'loading' }
  | { s: 'invalid' }
  | { s: 'invite'; days: number; credits: number; friend: boolean }
  | { s: 'redeeming' }
  | { s: 'done'; days: number; credits: number }
  | { s: 'error'; message: string };

/** /invite/:code (and the older /r/:code, same page): an owner pass link. Counts the click, then redeems once for a signed-in visitor. */
export function Referral() {
  const { code = '' } = useParams();
  const { session, loading, refresh } = useAuth();
  const [state, setState] = useState<State>({ s: 'loading' });
  const days = useRef(0);
  const credits = useRef(0);
  const friend = useRef(false);
  const started = useRef(false); // StrictMode runs effects twice; one click and one redeem

  useEffect(() => {
    if (loading || started.current) return;
    started.current = true;
    (async () => {
      try {
        const info = await saas().refLinkInfo(code);
        if (!info.valid) {
          clearRefLink();
          return setState({ s: 'invalid' });
        }
        days.current = info.days ?? 0;
        credits.current = info.credits ?? 0;
        friend.current = !!info.by_friend;
        if (!session) {
          storeRefLink(code, { days: days.current, credits: credits.current, friend: friend.current });
          return setState({ s: 'invite', days: days.current, credits: credits.current, friend: friend.current });
        }
        setState({ s: 'redeeming' });
        try {
          const r = await redeemOnce(code);
          setState({ s: 'done', days: r.days ?? 0, credits: r.credits ?? 0 });
          void refresh();
        } catch (e) {
          setState({ s: 'error', message: e instanceof ApiError ? e.message : 'Could not apply the invite. Try again.' });
        }
        clearRefLink();
      } catch {
        setState({ s: 'error', message: 'Could not load this invite. Check your connection and try again.' });
      }
    })();
  }, [code, session, loading, refresh]);

  // Signed out: the landing page carries the offer (stored above, shown as a banner); a dead link gets the sign-in page with a note.
  if (state.s === 'invite') return <Navigate to="/" replace />;
  if (state.s === 'invalid' && !session) return <Navigate to="/signin?invite=invalid" replace />;
  if (state.s === 'loading' || state.s === 'redeeming') return <PageSkeleton label="Loading your invite" />;
  return (
    <Page footer={false}>
      <div role="status" className="mx-auto flex max-w-md flex-col items-center py-16 text-center">
        {state.s === 'done' && (
          <>
            <CheckCircle2 className="size-8 text-success" aria-hidden="true" />
            <h1 className="mt-2 text-2xl font-semibold text-foreground">{state.credits ? `${state.credits} AI credits added` : `Your ${state.days} days start now`}</h1>
            <p className="mt-2 text-muted-foreground">{state.credits ? 'They are on your account now, on top of your monthly credits.' : 'Full AI access is on for your account.'}</p>
            <Button className="mt-6" asChild><Link to="/jobs">Go to jobs</Link></Button>
          </>
        )}
        {state.s === 'error' && (
          <>
            <h1 className="text-xl font-semibold text-foreground">This invite could not be applied</h1>
            <p role="alert" className="mt-2 text-muted-foreground">{state.message}</p>
            <Button className="mt-6" variant="secondary" asChild><Link to="/jobs">Go to jobs</Link></Button>
          </>
        )}
        {state.s === 'invalid' && (
          <>
            <h1 className="text-xl font-semibold text-foreground">This invite link is not valid</h1>
            <p className="mt-2 text-muted-foreground">It may have expired or reached its limit.</p>
            <Button className="mt-6" variant="secondary" asChild><Link to="/jobs">Browse jobs</Link></Button>
          </>
        )}
      </div>
    </Page>
  );
}
