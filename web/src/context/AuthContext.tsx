import { BETA_FREE } from '../lib/beta';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, saas } from '../lib/saas/client';
import { clearRefLink, pendingRefLink } from '../lib/referralLink';
import { clearRef, isNewAccount, pendingRef } from '../lib/referral';
import { useToast } from '../components/ui/toast';
import { pullServerProfile } from '../lib/serverProfile';
import { flushAccount, loadAccount, onSyncError } from '../lib/profileStorage';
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

/** Once per page load (StrictMode runs effects twice): posts a kept invite code for a new account. */
let claimTried = false;
let linkTried = false;

/** The signed-in plan, for code outside React (the AI helpers' messages). */
let knownPlan: PlanId = 'free';
export const currentPlan = () => knownPlan;

function withLeft(s: Session, left: number, feature?: Allowance): Session {
  const { credits, features } = s.usage;
  if (credits) {
    // `left` counts the bonus too, which is spent after the pool: the pool's share is whatever the bonus does not cover.
    const bonus = credits.bonus === undefined ? undefined : Math.min(credits.bonus, left);
    const used = Math.max(0, credits.limit - (left - (bonus ?? 0)));
    return { ...s, usage: { ...s.usage, credits: { ...credits, used, ...(bonus === undefined ? {} : { bonus }) }, creditsUsed: used } };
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
  const signOut = useCallback(async () => {
    void clearHostedToken();
    await flushAccount().catch(() => {}); // a profile change still waiting to be sent
    await saas().signOut().catch(() => {});
    setSession(null);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Personal data lives in the account (src/lib/profileStorage.ts): loaded on sign-in, dropped from memory on
  // sign-out. The matching profile then fills what the full profile lacks. The extension's sign-in comes from this one too.
  const userId = session?.user.id;
  const email = session?.user.email;
  useEffect(() => {
    if (loading) return;
    void loadAccount(userId ?? null).then(() => { if (userId) void pullServerProfile(); });
    if (userId && email) void renewExtensionToken(email);
  }, [userId, email, loading]);

  // An invite link opened before signing up: claim it for a new account, then show the bonus. Kept on a network or
  // server error, dropped on any answer (rewarded, rejected, already used, unknown) and for an older account.
  const toast = useToast();
  const createdAt = session?.user.createdAt;
  useEffect(() => {
    const code = userId && createdAt ? pendingRef() : null;
    if (!code || claimTried) return;
    if (!isNewAccount(createdAt!)) return clearRef();
    claimTried = true;
    saas().claimReferral(code).then(
      (r) => {
        clearRef();
        if (r.status !== 'rewarded') return;
        if (!BETA_FREE) toast(`A friend invited you: you both got ${r.credits ?? 20} AI credits.`, 'success');
        void refresh();
      },
      (e) => { if (e instanceof ApiError && e.status > 0 && e.status < 500) clearRef(); },
    );
  }, [userId, createdAt, toast, refresh]);

  // An owner pass link (/r/<code>) opened before signing in, where sign-in landed somewhere else (OAuth, email): redeem once,
  // say what happened, drop the key whatever the answer. The /r/ page itself redeems for the visitor it shows.
  useEffect(() => {
    const code = userId ? pendingRefLink() : null;
    if (!code || linkTried || window.location.pathname.startsWith('/r/')) return;
    linkTried = true;
    saas().redeemRefLink(code).then(
      (r) => { toast(`Your ${r.days} days of full AI access start now.`, 'success'); void refresh(); },
      (e) => { if (e instanceof ApiError && e.status !== 409) toast(e.message, 'error'); },
    ).finally(clearRefLink);
  }, [userId, toast, refresh]);

  useEffect(() => { knownPlan = session?.subscription.plan ?? 'free'; }, [session]);

  useEffect(() => onSyncError((message) => toast(message, 'error')), [toast]);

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
