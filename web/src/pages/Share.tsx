import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Page } from '../components/ui/page';
import { Button } from '../components/ui/button';
import { findIndexedJob } from '../lib/api';
import { canonicalJobUrl, jobFingerprint, parseShare } from '../lib/share';
import { addTrackedApplication, getStoredApplications, useAccountStatus } from '../lib/profileStorage';
import { useAuth } from '../context/AuthContext';
import { SignInPrompt } from '../components/auth/RequireAccount';
import type { TrackedApplication } from '../types/tracker';

type Step = 'working' | 'nourl' | 'signin' | { saved: TrackedApplication; already: boolean };

const LOOKUP_MS = 8000;

/**
 * The Android share target (public/manifest.json): a posting shared from LinkedIn, Naukri or a browser. One the index
 * already has opens on its job page, signed in or not; any other goes into the account's pipeline as Saved, which
 * needs signing in. The index lookup needs only the bot-check session, and is given up after a few seconds.
 */
export function Share() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [shared] = useState(() => parseShare({ title: params.get('title'), text: params.get('text'), url: params.get('url') }));
  const [step, setStep] = useState<Step>(shared.url ? 'working' : 'nourl');
  const started = useRef(false);
  const { session, loading } = useAuth();
  const status = useAccountStatus();
  // Saving reads the account's pipeline, so wait for it (signed out there is nothing to wait for).
  const ready = !loading && (!session || status !== 'loading');

  useEffect(() => {
    if (started.current || !shared.url || !ready) return;
    started.current = true;
    (async () => {
      const hit = await Promise.race([
        jobFingerprint(shared.url).then(findIndexedJob).catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), LOOKUP_MS)),
      ]);
      if (hit) return navigate(`/jobs/${encodeURIComponent(hit.id)}`, { replace: true });
      if (!session) return setStep('signin');
      const canonical = canonicalJobUrl(shared.url);
      const existing = getStoredApplications().find((a) => a.url && canonicalJobUrl(a.url) === canonical);
      if (existing) return setStep({ saved: existing, already: true });
      setStep({ saved: addTrackedApplication({ company: shared.company, title: shared.title, url: canonical, status: 'SAVED' }), already: false });
    })();
  }, [shared, navigate, ready, session]);

  return (
    <Page>
      <div className="mx-auto w-full max-w-sm sm:pt-6" aria-live="polite">
        {step === 'working' ? (
          <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Looking for this job…
          </p>
        ) : step === 'signin' ? (
          <SignInPrompt what="pipeline" />
        ) : step === 'nourl' ? (
          <>
            <h1 className="text-3xl font-semibold tracking-tight text-foreground">No link to save</h1>
            <p className="mt-2 text-base text-muted-foreground">
              What was shared has no web link in it. Share the job itself from LinkedIn, Naukri or your browser, or add it by hand in your pipeline.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild variant="primary"><Link to="/pipeline">Open pipeline</Link></Button>
            </div>
          </>
        ) : (
          <>
            <h1 className="text-3xl font-semibold tracking-tight text-foreground">{step.already ? 'Already in your pipeline' : 'Saved to your pipeline'}</h1>
            <div className="mt-4 rounded-md border border-border bg-card p-3.5">
              <p className="text-base font-medium text-foreground [overflow-wrap:anywhere]">{step.saved.title}</p>
              <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{step.saved.company}</p>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              {step.already ? 'You saved this job before.' : 'Kept in your account under Saved. Mark it applied from your pipeline once you have.'}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild variant="primary"><Link to="/pipeline">Open pipeline</Link></Button>
              <Button asChild variant="secondary">
                <a href={step.saved.url} target="_blank" rel="noopener noreferrer">Open the posting<ExternalLink /></a>
              </Button>
            </div>
          </>
        )}
      </div>
    </Page>
  );
}
