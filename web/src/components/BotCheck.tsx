import { useEffect, useState, useSyncExternalStore } from 'react';
import { Turnstile } from '@marsidev/react-turnstile';
import { ShieldCheck } from 'lucide-react';
import { Button } from './ui/button';
import { botCheck, exchangeTurnstile, type BotCheckWaiting } from '../lib/api';

// Local runs set VITE_TURNSTILE_SITE_KEY to Cloudflare's always-pass test key (1x00000000000000000000AA): the real key only
// works on careeragent.fyi.
const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '0x4AAAAAAFMlzAzHo74-FsaR';
const TIMEOUT_MS = 20_000;

/**
 * The Turnstile check, shown only while a job request is waiting for a JWT (see sessionJwt in lib/api).
 * A small card above the page, not a wall: everything else stays readable and clickable meanwhile.
 */
export function BotCheck() {
  const waiting = useSyncExternalStore(botCheck.subscribe, botCheck.current);
  return waiting ? <Card waiting={waiting} /> : null;
}

function Card({ waiting }: { waiting: BotCheckWaiting }) {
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
      className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-sm rounded-md border border-border-strong bg-card p-4 shadow-md lg:inset-x-auto lg:right-6 lg:bottom-6"
    >
      <h2 id="botcheck-title" className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ShieldCheck aria-hidden="true" className="size-4" />
        One quick check before the jobs load
      </h2>
      <p role="status" aria-live="polite" className="mt-1 text-sm text-muted-foreground">
        {failed ? 'We couldn’t verify this browser. Check your connection, or allow challenges.cloudflare.com if a blocker is on.' : 'Cloudflare is confirming you’re not a bot. Usually a second or two.'}
      </p>
      {failed ? (
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="primary" onClick={retry}>Retry</Button>
          <Button size="sm" onClick={() => waiting.reject(new Error('The bot check didn’t finish. Try again to load jobs.'))}>Not now</Button>
        </div>
      ) : (
        <div className="mt-3 min-h-[65px]">
          <Turnstile
            key={attempt}
            siteKey={SITE_KEY}
            onSuccess={(t) => void onToken(t)}
            onError={() => setFailed(true)}
            onExpire={() => setFailed(true)}
            options={{ theme: 'auto', size: 'flexible', appearance: 'interaction-only' }}
          />
        </div>
      )}
    </section>
  );
}
