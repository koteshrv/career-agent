import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Page } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { useAuth } from '../../context/AuthContext';
import { saas } from '../../lib/saas/client';
import { safeNext } from '../../components/auth/next';

/** Where Google/GitHub sign-in returns: confirm the new session cookie, then go on to `next`. */
export function AuthCallback() {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const providerError = params.get('error');
  const [failed, setFailed] = useState<string | null>(
    providerError ? (params.get('error_description') || 'Sign-in was cancelled or the provider refused it.') : null
  );

  useEffect(() => {
    if (providerError) return;
    let live = true;
    saas()
      .getSession()
      .then((s) => {
        if (!live) return;
        if (!s) return setFailed('We could not confirm your sign-in. The link may have expired.');
        setSession(s);
        navigate(next, { replace: true });
      })
      .catch(() => live && setFailed('We could not reach the sign-in service. Check your connection and try again.'));
    return () => { live = false; };
  }, [providerError, next, navigate, setSession]);

  return (
    <Page>
      <div className="mx-auto w-full max-w-sm sm:pt-6" aria-live="polite">
        {failed ? (
          <div role="alert">
            <h1 className="text-3xl font-semibold tracking-tight text-foreground">Sign-in didn’t finish</h1>
            <p className="mt-2 text-base text-muted-foreground">{failed}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild variant="primary">
                <Link to={`/signin?next=${encodeURIComponent(next)}`}>Try again</Link>
              </Button>
              <Button asChild variant="ghost">
                <Link to="/jobs">Keep browsing</Link>
              </Button>
            </div>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Signing you in…
          </p>
        )}
      </div>
    </Page>
  );
}
