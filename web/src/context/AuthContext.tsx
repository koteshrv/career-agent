import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { saas } from '../lib/saas/client';
import { pullServerProfile } from '../lib/serverProfile';
import { IS_SELFHOSTED } from '../lib/mode';
import type { Feature, Session } from '../lib/saas/types';

interface AuthState {
  session: Session | null;
  /** True until the first session check finishes. */
  loading: boolean;
  refresh: () => Promise<void>;
  setSession: (s: Session | null) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try { setSession(await saas().getSession()); } catch { setSession(null); } finally { setLoading(false); }
  }, []);
  const signOut = useCallback(async () => { await saas().signOut().catch(() => {}); setSession(null); }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // A signed-in user's profile lives on the server too; fold it into this browser once per sign-in.
  // Self-hosted keeps its search defaults in the local backend's Settings instead.
  const userId = session?.user.id;
  useEffect(() => { if (userId && !IS_SELFHOSTED) void pullServerProfile(); }, [userId]);

  const value = useMemo(() => ({ session, loading, refresh, setSession, signOut }), [session, loading, refresh, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Whether the signed-in user's plan includes a feature, plus remaining AI credits. */
export function useEntitlement(feature: Feature) {
  const { session, loading } = useAuth();
  const allowed = !!session?.entitlements.includes(feature);
  const creditsLeft = session ? Math.max(0, session.usage.creditsIncluded - session.usage.creditsUsed) : 0;
  return { allowed, signedIn: !!session, loading, creditsLeft };
}
