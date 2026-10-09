import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { Loader2, Zap } from 'lucide-react';
import { Page } from '../../components/ui/page';
import { Button } from '../../components/ui/button';
import { Field, Input } from '../../components/ui/field';
import { useAuth } from '../../context/AuthContext';
import { login } from '../../lib/selfhosted/client';
import { safeNext } from '../../components/auth/next';

/**
 * Selfhosted sign-in: the local instance's bootstrap username/password
 * (backend/config.json) against POST /api/login. Port of career-agent
 * frontend/src/components/Login.tsx.
 */
export function LocalSignIn() {
  const { session, loading, refresh } = useAuth();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loading && session) return <Navigate to={next} replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(username, password);
      await refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Invalid username or password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <div className="mx-auto w-full max-w-sm py-10">
        <div className="text-center mb-8">
          <div className="flex items-center justify-center gap-2">
            <Zap className="w-7 h-7 text-foreground" aria-hidden="true" />
            <h1 className="text-2xl font-bold tracking-tight">CareerAgent</h1>
          </div>
          <p className="text-muted-foreground text-sm mt-2">Sign in to your local instance</p>
        </div>

        <form onSubmit={onSubmit} className="space-y-3">
          <Field label="Username">
            <Input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </Field>
          <Field label="Password">
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : 'Sign in'}
          </Button>
        </form>

        {error && (
          <p role="alert" className="mt-4 text-sm text-destructive text-center">{error}</p>
        )}
      </div>
    </Page>
  );
}
