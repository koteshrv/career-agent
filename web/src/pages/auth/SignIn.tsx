import { BETA_FREE } from '../../lib/beta';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Gift, Loader2 } from 'lucide-react';
import { Page } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { Field, Input } from '../../components/ui/field';
import { useAuth } from '../../context/AuthContext';
import { saas, SAAS_MOCK, ApiError } from '../../lib/saas/client';
import { safeNext } from '../../components/auth/next';
import { usePlanCredits } from '../../lib/saas/hooks';
import { DAILY_LIMITS } from '../../lib/saas/limits';
import { pendingRefOffer } from '../../lib/referralLink';
import { Wordmark } from '../../components/Logo';

const RESEND_SECONDS = 30;
const a = 'text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground';
const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.45a5.5 5.5 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.57-5.17 3.57-8.81z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.29 14.29a7.2 7.2 0 0 1 0-4.58v-3.1H1.28a12 12 0 0 0 0 10.78l4.01-3.1z" />
      <path fill="#EA4335" d="M12 4.77c1.76 0 3.34.6 4.59 1.8l3.44-3.44A11.5 11.5 0 0 0 12 0 12 12 0 0 0 1.28 6.61l4.01 3.1C6.23 6.88 8.88 4.77 12 4.77z" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/** One page for sign-in and sign-up: OAuth, or an emailed 6-digit code. No passwords. */
export function SignIn() {
  const { session, loading, setSession } = useAuth();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));

  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState<'google' | 'github' | 'send' | 'verify' | null>(null);
  const [resendIn, setResendIn] = useState(0);
  // Back from the Google/GitHub page restores this page from the browser cache with the spinner still on.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => { if (e.persisted) setBusy(null); };
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);
  const codeRef = useRef<HTMLInputElement>(null);
  const freeCredits = usePlanCredits().free;
  const [offer] = useState(pendingRefOffer);
  const deadInvite = params.get('invite') === 'invalid';

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  useEffect(() => {
    if (step === 'code') codeRef.current?.focus();
  }, [step]);

  if (loading) return <Page><p role="status" className="sr-only">Checking your session…</p></Page>;
  // Covers both "already signed in" and the moment a code is verified.
  if (session) return <Navigate to={next} replace />;

  const oauth = (provider: 'google' | 'github') => {
    setBusy(provider);
    setError(null);
    const returnTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
    window.location.assign(saas().oauthUrl(provider, returnTo));
  };

  const sendCode = async (e?: FormEvent) => {
    e?.preventDefault();
    const addr = email.trim();
    if (!addr) return setError('Enter your email address.');
    setBusy('send');
    setError(null);
    try {
      await saas().signInWithEmail(addr);
      setEmail(addr);
      setStep('code');
      setResendIn(RESEND_SECONDS);
      setStatus(`We sent a code to ${addr}.`);
    } catch (err) {
      // 429 means a code was already sent and is still valid — stranding the
      // user on the email step leaves them holding a code with nowhere to type it.
      if (err instanceof ApiError && err.status === 429) {
        setEmail(addr);
        setStep('code');
        setResendIn(RESEND_SECONDS);
        setStatus(errorText(err));
      } else {
        setError(errorText(err));
      }
    } finally {
      setBusy(null);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setError('Enter the 6-digit code from the email.');
    setBusy('verify');
    setError(null);
    try {
      setSession(await saas().verifyEmailCode(email, code));
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  };

  const changeEmail = () => {
    setStep('email');
    setCode('');
    setError(null);
    setStatus('');
  };

  return (
    // full: the sign-in column centres on the screen rather than in an 800px measure.
    <Page width="full">
      <div className="mx-auto w-full max-w-sm sm:pt-6">
        <h1 className="text-3xl font-semibold tracking-tight text-foreground">
          {step === 'email' ? <>Sign in to <Wordmark /></> : 'Check your email'}
        </h1>
        <p className="mt-1 text-base text-muted-foreground">
          {step === 'email' ? (
            'New here? The same steps create your account. No password needed.'
          ) : (
            <>
              Enter the 6-digit code we sent to <span className="text-foreground break-all">{email}</span>.
            </>
          )}
        </p>

        {deadInvite && <p className="mt-5 text-sm text-muted-foreground">This invite link is no longer valid.</p>}
        {offer && (
          <div className="mt-5 flex gap-3 rounded-lg border border-border-strong bg-card px-4 py-3.5">
            <Gift className="mt-0.5 size-5 shrink-0 text-primary-text" aria-hidden="true" />
            <div>
              <p className="text-base font-medium text-foreground">
                {offer.friend ? `A friend invited you: ${offer.credits} free AI credits` : `${offer.days} days of full AI access, free`}
              </p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {offer.friend ? 'Create your account to claim them.' : 'Sign in or create an account and it starts right away. No card needed.'}
              </p>
            </div>
          </div>
        )}

        {step === 'email' && (
          <p className="mt-4 rounded-md bg-primary-soft px-3.5 py-2.5 text-sm text-primary-text">
            One account for the whole search: find jobs, tailor a resume, apply, autofill the form and track every application.
          </p>
        )}
        <p role="status" aria-live="polite" className="sr-only">{status}</p>

        {step === 'email' ? (
          <div className="mt-8">
            <div className="flex flex-col gap-3">
              <Button size="lg" className="w-full" onClick={() => oauth('google')} disabled={busy !== null}>
                {busy === 'google' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <GoogleIcon />}
                Continue with Google
              </Button>
              <Button size="lg" className="w-full" onClick={() => oauth('github')} disabled={busy !== null}>
                {busy === 'github' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <GitHubIcon />}
                Continue with GitHub
              </Button>
            </div>

            <div className="my-6 flex items-center gap-3 text-sm text-muted-foreground" aria-hidden="true">
              <span className="h-px flex-1 bg-border" />
              or
              <span className="h-px flex-1 bg-border" />
            </div>

            <form onSubmit={sendCode} noValidate className="flex flex-col gap-4">
              <Field label="Email" error={error}>
                <Input
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={busy !== null}
                />
              </Field>
              <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy !== null} loading={busy === 'send'}>
                {busy === 'send' ? 'Sending…' : 'Email me a code'}
              </Button>
            </form>

            <p className="mt-6 text-sm text-muted-foreground">
              By continuing you agree to the <Link to="/terms" className={a}>Terms</Link> and{' '}
              <Link to="/privacy" className={a}>Privacy Policy</Link>, and confirm you are 18 or older.
            </p>
          </div>
        ) : (
          <form onSubmit={verify} noValidate className="mt-8 flex flex-col gap-4">
            <Field label="6-digit code" error={error} hint={SAAS_MOCK ? `Mock mode: the code is 123456.` : undefined}>
              <Input
                ref={codeRef}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                placeholder="000000"
                className="font-mono tracking-[0.4em] text-lg"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                disabled={busy === 'verify'}
              />
            </Field>
            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy !== null} loading={busy === 'verify'}>
              {busy === 'verify' ? 'Verifying…' : 'Verify and continue'}
            </Button>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <Button variant="link" onClick={changeEmail}>Use a different email</Button>
              {resendIn > 0 ? (
                <span className="text-muted-foreground">Resend code in {resendIn}s</span>
              ) : (
                <Button variant="link" onClick={() => void sendCode()} disabled={busy !== null}>
                  {busy === 'send' ? 'Sending…' : 'Resend code'}
                </Button>
              )}
            </div>
          </form>
        )}

        <p className="mt-10 border-t border-border pt-6 text-sm text-muted-foreground">
          <span className="text-foreground">Why sign in?</span> A free account raises your daily browsing from {DAILY_LIMITS.anon.toLocaleString('en-IN')} to {DAILY_LIMITS.free.toLocaleString('en-IN')} postings, {BETA_FREE ? 'AI match scores and drafts' : <>{freeCredits.toLocaleString('en-IN')} <Link to="/help/ai-credits" className={a}>AI credits</Link> a
          month for match scores and drafts</>}, a stored resume, and AI help in the browser extension. No card needed.
        </p>
      </div>
    </Page>
  );
}
