import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Turnstile } from '@marsidev/react-turnstile';
import { Button } from './ui/button';
import { botCheck, exchangeTurnstile, type BotCheckWaiting } from '../lib/api';

// Local runs set VITE_TURNSTILE_SITE_KEY to Cloudflare's always-pass test key (1x00000000000000000000AA): the real key only
// works on careeragent.fyi.
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '0x4AAAAAAFMlzAzHo74-FsaR';
const TIMEOUT_MS = 20_000;

/**
 * The Turnstile check runs on its own page, once: when a job request needs a JWT and none is cached, this sends the
 * visitor to /verify and back afterwards. The token then lasts 7 days (see lib/api), so it rarely comes up again.
 */
export function BotCheck() {
  const waiting = useSyncExternalStore(botCheck.subscribe, botCheck.current);
  const { pathname, search } = useLocation();
  const nav = useNavigate();
  useEffect(() => {
    if (waiting && pathname !== '/verify') nav(`/verify?next=${encodeURIComponent(pathname + search)}`, { replace: true });
  }, [waiting, pathname, search, nav]);
  return null;
}

/** /verify: the check on a page of its own. Goes back to where the visitor was as soon as it passes. */
export function Verify() {
  const waiting = useSyncExternalStore(botCheck.subscribe, botCheck.current);
  const [params] = useSearchParams();
  const nav = useNavigate();
  const next = params.get('next');
  const back = next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/verify') ? next : '/jobs';
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (waiting) setSeen(true);
    else if (seen) nav(back, { replace: true });
  }, [waiting, seen, back, nav]);
  // Opened directly with a cached token, or after the check already passed: nothing to do here.
  useEffect(() => {
    const t = setTimeout(() => { if (!botCheck.current()) nav(back, { replace: true }); }, 800);
    return () => clearTimeout(t);
  }, [back, nav]);
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md items-center justify-center px-4">
      {waiting ? <Card waiting={waiting} onCancel={() => nav(back, { replace: true })} /> : <p className="text-sm text-muted-foreground">One moment…</p>}
    </main>
  );
}

function Card({ waiting, onCancel }: { waiting: BotCheckWaiting; onCancel: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (failed) return;
    const t = setTimeout(() => setFailed(true), TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [failed, attempt]);

  const onToken = async (token: string) => {
    try {
      waiting.resolve(await exchangeTurnstile(token));
    } catch {
      setFailed(true);
    }
  };
  const retry = () => {
    setFailed(false);
    setAttempt((a) => a + 1);
  };

  return (
    <section
      aria-labelledby="botcheck-title"
      className="w-full text-center"
    >
      <h2 id="botcheck-title" className="text-2xl font-semibold text-foreground">
        Verify you are human
      </h2>
      <p role="status" aria-live="polite" className="mt-1 text-sm text-muted-foreground">
        {failed ? 'We couldn’t verify this browser. Check your connection, or allow challenges.cloudflare.com if a blocker is on.' : `${window.location.hostname} needs to review the security of your connection before proceeding.`}
      </p>
      {failed ? (
        <div className="mt-3 flex justify-center gap-2">
          <Button size="sm" variant="primary" onClick={retry}>Retry</Button>
          <Button size="sm" onClick={() => { waiting.reject(new Error('The bot check didn’t finish. Try again to load jobs.')); onCancel(); }}>Not now</Button>
        </div>
      ) : (
        <div className="mt-6 flex min-h-[65px] justify-center">
          <Turnstile
            key={attempt}
            siteKey={SITE_KEY}
            onSuccess={(t) => void onToken(t)}
            onError={() => setFailed(true)}
            onExpire={() => setFailed(true)}
            options={{ theme: 'auto', size: 'normal', appearance: 'always' }}
          />
        </div>
      )}
    </section>
  );
}
