import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { saas } from '../lib/saas/client';
import { pullServerProfile } from '../lib/serverProfile';
import { clearHostedToken, getHostedState, needsRenewal, sendHostedToken } from '../lib/extensionBridge';
import type { Allowance, Feature, PlanId, Session } from '../lib/saas/types';
import { allowanceLeft } from '../lib/saas/limits';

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
 * Every AI response carries what is left after it: of the monthly credit pool, or on an older API of that
 * feature's allowance. The AI helpers (src/lib/saas/ai.ts) run outside React too, so they announce that number as an event
 * and the provider folds it into the live session; <CreditMeter> and the gates then update without refetching.
 */
/** Once per page load: an extension on hosted whose token is missing or ends within a day gets a fresh one. */
let renewalTried = false;
async function renewExtensionToken(email: string) {
  if (renewalTried) return;
  renewalTried = true;
  try {
    if (needsRenewal(await getHostedState())) await sendHostedToken(await saas().extensionToken(), email);
  } catch {
    // No extension, or an API without /v1/auth/extension-token: the extension keeps what it has.
  }
}

const CREDITS_EVENT = 'careeragent_credits_left';
export const setCreditsLeft = (creditsLeft: number, feature?: Allowance) =>
  window.dispatchEvent(new CustomEvent(CREDITS_EVENT, { detail: { left: creditsLeft, feature } }));

/** The signed-in plan, for code outside React (the AI helpers' messages). */
let knownPlan: PlanId = 'free';
export const currentPlan = () => knownPlan;

function withLeft(s: Session, left: number, feature?: Allowance): Session {
  const { credits, features } = s.usage;
  if (credits) {
    const used = Math.max(0, credits.limit - left);
    return { ...s, usage: { ...s.usage, credits: { ...credits, used }, creditsUsed: used } };
  }
  if (!features) return { ...s, usage: { ...s.usage, creditsUsed: Math.max(0, s.usage.creditsIncluded - left) } };
  const f = feature && features[feature];
  return f ? { ...s, usage: { ...s.usage, features: { ...features, [feature]: { ...f, used: Math.max(0, f.limit - left) } } } } : s;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try { setSession(await saas().getSession()); } catch { setSession(null); } finally { setLoading(false); }
  }, []);
  const signOut = useCallback(async () => { void clearHostedToken(); await saas().signOut().catch(() => {}); setSession(null); }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // A signed-in user's profile lives on the server too; fold it into this browser once per sign-in.
  // The extension's sign-in comes from this one too.
  const userId = session?.user.id;
  const email = session?.user.email;
  useEffect(() => {
    if (!userId) return;
    void pullServerProfile();
    if (email) void renewExtensionToken(email);
  }, [userId, email]);

  useEffect(() => { knownPlan = session?.subscription.plan ?? 'free'; }, [session]);

  useEffect(() => {
    const onCredits = (e: Event) => {
      const { left, feature } = (e as CustomEvent<{ left: number; feature?: Allowance }>).detail;
      setSession((s) => (s ? withLeft(s, left, feature) : s));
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

/** Whether the signed-in user's plan includes a feature, plus how many more calls of it this month's credits cover. */
export function useEntitlement(feature: Feature) {
  const { session, loading } = useAuth();
  const allowed = !!session?.entitlements.includes(feature);
  const creditsLeft = session ? allowanceLeft(session.usage, feature) : 0;
  return { allowed, signedIn: !!session, loading, creditsLeft };
}
