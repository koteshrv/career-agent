import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, saas } from '../lib/saas/client';
import { clearRefLink, pendingRefLink, redeemOnce } from '../lib/referralLink';
import { useToast } from '../components/ui/toast';
import { pullServerProfile } from '../lib/serverProfile';
import { flushAccount, loadAccount, onSyncError } from '../lib/profileStorage';
import { clearHostedToken, EXTENSION_STATE_EVENT, getHostedState, needsRenewal, sendHostedToken } from '../lib/extensionBridge';
import type { Allowance, Feature, PlanId, Session } from '../lib/saas/types';
import { allowanceLeft } from '../lib/saas/limits';
import { SELFHOST } from '../lib/mode';
import { isAuthError, selfhost } from '../lib/selfhost';

interface AuthState {
  session: Session | null;
  /** True until the first session check finishes. */
  loading: boolean;
  refresh: () => Promise<void>;
  setSession: (s: Session | null) => void;
  signOut: () => Promise<void>;
  /** Self-hosted with a SELFHOST_PASSWORD: the local login needs it before the session can load. */
  locked: boolean;
  unlock: (password: string) => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * Every AI response carries what is left after it: of the monthly credit pool, or on an older API of that
 * feature's allowance. The AI helpers (src/lib/saas/ai.ts) run outside React too, so they announce that number as an event
 * and the provider folds it into the live session; <CreditMeter> and the gates then update without refetching.
 */
/**
 * Signed in here means signed in there: an extension with no live token (fresh install, expired, signed out earlier) or
 * one ending within a day gets a fresh token over the bridge, silently. Tried on load, whenever the tab becomes visible
 * and every half hour; at most once a minute, and not at all when the user signed out inside the extension.
 */
let lastRenewal = 0;
async function renewExtensionToken(email: string) {
  if (Date.now() - lastRenewal < 60_000) return;
  lastRenewal = Date.now();
  try {
    if (needsRenewal(await getHostedState())) {
      await sendHostedToken(await saas().extensionToken(), email);
      window.dispatchEvent(new Event(EXTENSION_STATE_EVENT));
    }
  } catch {
    // No extension, or an API without /v1/auth/extension-token: nothing to do; Settings offers Reconnect.
  }
}

const CREDITS_EVENT = 'careeragent_credits_left';
export const setCreditsLeft = (creditsLeft: number, feature?: Allowance) =>
  window.dispatchEvent(new CustomEvent(CREDITS_EVENT, { detail: { left: creditsLeft, feature } }));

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

export const SIGNED_IN_HINT = 'careeragent-signed-in';
export const wasSignedIn = () => { try { return localStorage.getItem(SIGNED_IN_HINT) === '1'; } catch { return false; } };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  const [locked, setLocked] = useState(false);

  const refresh = useCallback(async () => {
    try {
      // Self-hosted: one local user. The login cookie comes first, then the ordinary session read.
      if (SELFHOST) await selfhost().login();
      setLocked(false);
      setSession(await saas().getSession());
    } catch (e) { if (SELFHOST && isAuthError(e)) setLocked(true); setSession(null); } finally { setLoading(false); }
  }, []);
  const unlock = useCallback(async (password: string) => {
    await selfhost().login(password);
    setLocked(false);
    setSession(await saas().getSession());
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
    void loadAccount(userId ?? null, email).then(() => { if (userId) void pullServerProfile(); });
    if (!userId || !email || SELFHOST) return;
    void renewExtensionToken(email);
    const onVisible = () => { if (document.visibilityState === 'visible') void renewExtensionToken(email); };
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(() => void renewExtensionToken(email), 30 * 60_000);
    return () => { document.removeEventListener('visibilitychange', onVisible); clearInterval(timer); };
  }, [userId, email, loading]);

  const toast = useToast();
  // An owner pass link (/r/<code>) opened before signing in, where sign-in landed somewhere else (OAuth, email): redeem once,
  // say what happened, drop the key whatever the answer. The /r/ page itself redeems for the visitor it shows.
  useEffect(() => {
    const code = userId && !SELFHOST ? pendingRefLink() : null;
    if (!code || linkTried || /^\/(r|invite)\//.test(window.location.pathname)) return;
    linkTried = true;
    redeemOnce(code).then(
      (r) => { toast(r.credits ? `You got ${r.credits} free AI credits.` : `Your ${r.days} days of full AI access start now.`, 'success'); void refresh(); },
      (e) => { if (e instanceof ApiError && e.status !== 409) toast(e.message, 'error'); },
    ).finally(clearRefLink);
  }, [userId, toast, refresh]);

  useEffect(() => { knownPlan = session?.subscription.plan ?? 'free'; }, [session]);
  // A hint for the next page load, read before the session answers: '/' then waits instead of flashing the landing page.
  useEffect(() => { if (!loading) try { if (session) localStorage.setItem(SIGNED_IN_HINT, '1'); else localStorage.removeItem(SIGNED_IN_HINT); } catch { /* storage blocked */ } }, [session, loading]);

  useEffect(() => onSyncError((message) => toast(message, 'error')), [toast]);

  useEffect(() => {
    const onCredits = (e: Event) => {
      const { left, feature } = (e as CustomEvent<{ left: number; feature?: Allowance }>).detail;
      setSession((s) => (s ? withLeft(s, left, feature) : s));
    };
    window.addEventListener(CREDITS_EVENT, onCredits);
    return () => window.removeEventListener(CREDITS_EVENT, onCredits);
  }, []);

  const value = useMemo(() => ({ session, loading, refresh, setSession, signOut, locked, unlock }), [session, loading, refresh, signOut, locked, unlock]);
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
  const creditsLeft = session ? (session.unlimited || SELFHOST ? Infinity : allowanceLeft(session.usage, feature)) : 0;
  return { allowed, signedIn: !!session, loading, creditsLeft };
}
