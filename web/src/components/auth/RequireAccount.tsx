import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, LogIn } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { hasBrowserCopy, refreshAccount, useAccountStatus } from '../../lib/profileStorage';
import { Button } from '../ui/button';
import { EmptyState } from '../ui/empty-state';

/**
 * Personal pages (profile, pipeline, drafts, For you) need an account: that is where their data lives. Signed out it
 * asks to sign in; signed in it waits for the account's data, and offers a retry when that did not load.
 */
export function RequireAccount({ what, children }: { what: string; children: ReactNode }) {
  const { session, loading } = useAuth();
  const status = useAccountStatus();
  if (loading || (session && status === 'loading')) return <p className="p-6 text-sm text-muted-foreground" role="status" aria-busy="true">Loading your account</p>;
  if (!session) return <SignInPrompt what={what} />;
  if (status === 'error') {
    return (
      <EmptyState
        icon={<AlertCircle />}
        title="Your account did not load"
        body="Check your connection and try again. Nothing was changed."
        action={<Button variant="primary" onClick={() => void refreshAccount()}>Try again</Button>}
      />
    );
  }
  return <>{children}</>;
}

export function SignInPrompt({ what }: { what: string }) {
  const { pathname, search } = useLocation();
  return (
    <EmptyState
      icon={<LogIn />}
      title={`Sign in to see your ${what}`}
      body={
        hasBrowserCopy()
          ? 'Your profile, pipeline, scores and drafts are kept in your account, so every device shows the same. What this browser saved before moves into your account when you sign in.'
          : 'Your profile, pipeline, scores and drafts are kept in your account, so every device shows the same. Browsing and searching jobs needs no account.'
      }
      action={
        <>
          <Button asChild variant="primary">
            <Link to={`/signin?next=${encodeURIComponent(pathname + search)}`}>Sign in</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to="/jobs">Browse jobs</Link>
          </Button>
        </>
      }
    />
  );
}

/** For a personal action (pin, mark applied, save): runs it signed in, otherwise goes to sign-in and back here. */
export function useSignedInAction() {
  const { session } = useAuth();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (run: () => void) => (session ? run() : navigate(`/signin?next=${encodeURIComponent(pathname + search)}`));
}
