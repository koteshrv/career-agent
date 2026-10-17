import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { saas } from '../lib/saas/client';
import { pullServerProfile } from '../lib/serverProfile';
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

/**
 * Every AI response carries the credits left after it. The AI helpers (src/lib/saas/ai.ts)
 * run outside React too, so they announce that number as an event and the provider folds it
 * into the live session; <CreditMeter> and the gates then update without refetching.
 */
const CREDITS_EVENT = 'careeragent_credits_left';
export const setCreditsLeft = (creditsLeft: number) => window.dispatchEvent(new CustomEvent(CREDITS_EVENT, { detail: creditsLeft }));

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try { setSession(await saas().getSession()); } catch { setSession(null); } finally { setLoading(false); }
  }, []);
  const signOut = useCallback(async () => { await saas().signOut().catch(() => {}); setSession(null); }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // A signed-in user's profile lives on the server too; fold it into this browser once per sign-in.
  const userId = session?.user.id;
  useEffect(() => { if (userId) void pullServerProfile(); }, [userId]);

  useEffect(() => {
    const onCredits = (e: Event) => {
      const left = (e as CustomEvent<number>).detail;
      setSession((s) => (s ? { ...s, usage: { ...s.usage, creditsUsed: Math.max(0, s.usage.creditsIncluded - left) } } : s));
    };
    window.addEventListener(CREDITS_EVENT, onCredits);
    return () => window.removeEventListener(CREDITS_EVENT, onCredits);
  }, []);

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
