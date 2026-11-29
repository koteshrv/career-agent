import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

/** Renders children for signed-in users; sends everyone else to /signin with a way back. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  const { pathname, search } = useLocation();
  if (loading) return <p className="sr-only" role="status">Checking your session…</p>;
  if (!session) return <Navigate to={`/signin?next=${encodeURIComponent(pathname + search)}`} replace />;
  return <>{children}</>;
}
