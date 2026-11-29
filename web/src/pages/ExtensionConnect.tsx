import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { useAuth } from '../context/AuthContext';
import { ApiError, saas } from '../lib/saas/client';
import { getHostedState, sendHostedToken } from '../lib/extensionBridge';
import { InstallExtension } from '../components/InstallExtension';
import { usePublicConfig } from '../lib/saas/hooks';

type Step = 'working' | 'signin' | 'missing' | 'soon' | 'connected' | 'selfhost' | { error: string };

/**
 * Opened by the extension's "Sign in": signs the user in if needed, mints POST /v1/auth/extension-token and hands
 * it to the extension (set_hosted_token).
 */
export function ExtensionConnect() {
  const { session, loading } = useAuth();
  const [step, setStep] = useState<Step>('working');
  const [attempt, setAttempt] = useState(0);
  const email = session?.user.email;
  // GET /v1/config names the extension id; wait for it (or its failure) before the first ping.
  const config = usePublicConfig();
  const configSettled = config.data !== undefined || config.error !== undefined;

  useEffect(() => {
    if (loading || !configSettled) return;
    let live = true;
    const show = (s: Step) => live && setStep(s);
    (async () => {
      const hosted = await getHostedState();
      if (!hosted) return show('missing');
      if (hosted.mode === 'selfhost') return show('selfhost');
      let token;
      try {
        token = await saas().extensionToken();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return show('signin');
        // 404 is an API without the route. A fetch that never gets an answer is the same API refusing the credentialed
        // request (its CORS predates cookies). ponytail: a real outage reads as "soon" too; tell them apart if it matters.
        if (!(e instanceof ApiError) || e.status === 404) return show('soon');
        return show({ error: e.message });
      }
      try {
        show((await sendHostedToken(token, email)) ? 'connected' : 'selfhost');
      } catch (e) {
        show({ error: `The extension did not take the sign-in (${e instanceof Error ? e.message : String(e)}). Update the extension and try again.` });
      }
    })();
    return () => { live = false; };
  }, [loading, configSettled, email, attempt]);

  if (step === 'signin') return <Navigate to="/signin?next=%2Fextension%2Fconnect" replace />;

  const retry = (
    <Button variant="primary" onClick={() => { setStep('working'); setAttempt((n) => n + 1); }}>Try again</Button>
  );
  const view: { title: string; body: React.ReactNode; actions?: React.ReactNode } | null =
    step === 'working' ? null
    : step === 'missing' ? {
        title: 'The extension is not installed',
        body: attempt > 0 ? "Still not detected. Install it from the Chrome Web Store, reload this page, then try again." : 'Install the CareerAgent extension in this browser, then come back to this page.',
        actions: (
          <>
            <InstallExtension variant="primary" />
            <Button variant="ghost" onClick={() => { setStep('working'); setAttempt((n) => n + 1); }}>I installed it</Button>
          </>
        ),
      }
    : step === 'soon' ? {
        title: 'Connecting the extension will be available soon',
        body: 'Until then the extension works on its own: autofill and your pipeline do not need an account.',
        actions: <Button asChild variant="ghost"><Link to="/jobs">Back to jobs</Link></Button>,
      }
    : step === 'connected' ? {
        title: 'Connected',
        body: `The extension is signed in to CareerAgent${email ? ` as ${email}` : ''}. You can close this tab.`,
        actions: <Button asChild variant="ghost"><Link to="/jobs">Back to jobs</Link></Button>,
      }
    : step === 'selfhost' ? {
        title: 'Your extension is set to a self-hosted server',
        body: 'It keeps using that server. To use your CareerAgent account instead, choose CareerAgent under Connect to in the extension’s Settings, then try again.',
        actions: retry,
      }
    : { title: 'The extension was not connected', body: step.error, actions: retry };

  return (
    <Page>
      <div className="mx-auto w-full max-w-sm sm:pt-6" aria-live="polite">
        {view ? (
          <div role={typeof step === 'object' ? 'alert' : undefined}>
            <h1 className="text-3xl font-semibold tracking-tight text-foreground">{view.title}</h1>
            <p className="mt-2 text-base text-muted-foreground">{view.body}</p>
            {view.actions && <div className="mt-6 flex flex-wrap gap-3">{view.actions}</div>}
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Connecting the extension…
          </p>
        )}
      </div>
    </Page>
  );
}
