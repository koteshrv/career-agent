import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useSelfhostStatus } from '../../components/selfhost/useSelfhost';
import { PageSkeleton } from '../../components/ui/skeleton';
import { Button } from '../../components/ui/button';
import { Field, Input } from '../../components/ui/field';
import { Logo } from '../../components/Logo';
import { needsSetup } from '../../lib/selfhost';
import { setupDone } from '../../lib/setupFlag';

/** `/` in a self-hosted build: the setup wizard while the server is empty, then Jobs. */
export function SelfhostRoot() {
  const { loading } = useAuth();
  const { data, error } = useSelfhostStatus(false);
  if (loading || (!data && !error)) return <PageSkeleton />;
  return <Navigate to={data && needsSetup(data) && !setupDone() ? '/setup' : '/jobs'} replace />;
}

/** The SELFHOST_PASSWORD gate: the login cookie is only set once the password is right. */
export function Unlock() {
  const { unlock } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await unlock(password); } catch { setError('That password is not right.'); setBusy(false); }
  };
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4 text-foreground">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5">
        <Logo />
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Enter your password</h1>
          <p className="mt-1 text-sm text-muted-foreground">This CareerAgent server is protected with the password set in its .env file.</p>
        </div>
        <Field label="Password" error={error}>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!password}>Unlock</Button>
      </form>
    </div>
  );
}
