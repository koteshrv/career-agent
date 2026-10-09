import { ApiError, type CheckoutOrder, type Invoice, type SaasClient } from './client';
import { planById, priceFor } from './plans';
import type { BillingInterval, Currency, Session } from './types';

/**
 * In-browser stand-in for the account API, installed only when VITE_SAAS_MOCK=1.
 * State lives in localStorage so it survives the OAuth "redirect" and reloads.
 * Email code is always 123456. Signing back in with the same email restores
 * the last account (plan, credits, invoices); a different email starts fresh.
 */
const KEY = 'careeragent-saas-mock';
export const MOCK_CODE = '123456';

interface MockState {
  account: Session | null;
  signedIn: boolean;
  invoices: Invoice[];
  pending: { orderId: string; interval: BillingInterval; currency: Currency; amount: number } | null;
}

const load = (): MockState => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s) return s;
  } catch { /* fall through to a fresh state */ }
  return { account: null, signedIn: false, invoices: [], pending: null };
};
const save = (s: MockState) => localStorage.setItem(KEY, JSON.stringify(s));
const delay = <T>(v: T, ms = 400) => new Promise<T>((r) => setTimeout(() => r(v), ms));
const id = (prefix: string) => `${prefix}_mock_${Math.random().toString(36).slice(2, 10)}`;

function freeSession(email: string, name: string | null): Session {
  return {
    user: { id: id('usr'), email, name, avatarUrl: null, emailVerified: true, createdAt: new Date().toISOString() },
    subscription: { plan: 'free', status: 'none', interval: null, currency: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, provider: null },
    usage: { creditsIncluded: 0, creditsUsed: 0, resetsAt: null },
    entitlements: [],
  };
}

function signIn(email: string, name: string | null): Session {
  const s = load();
  if (!s.account || s.account.user.email !== email) {
    s.account = freeSession(email, name);
    s.invoices = [];
  }
  s.signedIn = true;
  save(s);
  return s.account;
}

/** Runs `fn` on the signed-in account and persists the result; 401 when signed out. */
async function withAccount(fn: (a: Session, s: MockState) => Session): Promise<Session> {
  const s = load();
  if (!s.signedIn || !s.account) throw new ApiError(401, 'Sign in first.');
  s.account = fn(s.account, s);
  save(s);
  return delay(s.account);
}

export const mockClient: SaasClient = {
  getSession: () => {
    const s = load();
    return delay(s.signedIn ? s.account : null, 150);
  },

  signInWithEmail: (email) => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Promise.reject(new ApiError(400, 'Enter a valid email address.'));
    return delay({ sent: true as const });
  },

  verifyEmailCode: (email, code) =>
    code.trim() === MOCK_CODE
      ? delay(signIn(email.trim().toLowerCase(), null))
      : delay(null).then(() => Promise.reject(new ApiError(400, 'That code is not right or has expired.'))),

  // A real provider round-trip ends at returnTo with a session cookie set; the mock signs in now and goes straight there.
  oauthUrl: (provider, returnTo) => {
    signIn(`mock.user@${provider === 'google' ? 'gmail.com' : 'github.com'}`, 'Mock User');
    return returnTo;
  },

  signOut: () => {
    const s = load();
    s.signedIn = false;
    save(s);
    return delay(undefined, 100);
  },

  createCheckout: ({ interval, currency }) => {
    const s = load();
    if (!s.signedIn) return Promise.reject(new ApiError(401, 'Sign in first.'));
    const price = priceFor(planById('pro'), currency, interval);
    if (!price) return Promise.reject(new ApiError(400, 'That price is not available.'));
    const order: CheckoutOrder = { provider: 'razorpay', orderId: id('order'), keyId: 'rzp_test_mock', amount: price.amount, currency };
    s.pending = { orderId: order.orderId, interval, currency, amount: price.amount };
    save(s);
    return delay(order);
  },

  confirmCheckout: ({ orderId }) =>
    withAccount((a, s) => {
      const p = s.pending;
      if (!p || p.orderId !== orderId) throw new ApiError(400, 'Unknown order.');
      const end = new Date();
      if (p.interval === 'year') end.setFullYear(end.getFullYear() + 1);
      else end.setMonth(end.getMonth() + 1);
      const periodEnd = end.toISOString();
      s.pending = null;
      s.invoices.unshift({ id: id('inv'), date: new Date().toISOString(), amount: p.amount, currency: p.currency, status: 'paid', url: null });
      return {
        ...a,
        subscription: { plan: 'pro', status: 'active', interval: p.interval, currency: p.currency, currentPeriodEnd: periodEnd, cancelAtPeriodEnd: false, provider: 'razorpay' },
        usage: { creditsIncluded: planById('pro').credits, creditsUsed: 0, resetsAt: periodEnd },
        entitlements: [...planById('pro').entitlements],
      };
    }),

  cancelSubscription: () =>
    withAccount((a) => {
      if (a.subscription.plan !== 'pro') throw new ApiError(400, 'No active subscription.');
      return { ...a, subscription: { ...a.subscription, cancelAtPeriodEnd: true } };
    }),

  resumeSubscription: () =>
    withAccount((a) => {
      if (a.subscription.plan !== 'pro') throw new ApiError(400, 'No subscription to resume.');
      return { ...a, subscription: { ...a.subscription, cancelAtPeriodEnd: false } };
    }),

  listInvoices: () => {
    const s = load();
    return s.signedIn ? delay(s.invoices) : Promise.reject(new ApiError(401, 'Sign in first.'));
  },

  deleteAccount: () => {
    localStorage.removeItem(KEY);
    return delay(undefined);
  },
};
