import { ApiError, type CheckoutOrder, type Invoice, type NodeToken, type SaasClient, type ServerProfile } from './client';
import { planById, priceFor } from './plans';
import type { BillingInterval, Currency, Feature, Session } from './types';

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
  profile?: ServerProfile | null;
  tokens?: NodeToken[];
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

/**
 * Mock AI metering: 401 signed out, 403 without the feature, 402 with no
 * credits; otherwise spends min(n, remaining) and returns how many it spent.
 */
function spend(feature: Feature, n: number): { spent: number; creditsLeft: number } {
  const s = load();
  if (!s.signedIn || !s.account) throw new ApiError(401, 'Sign in to use AI features.');
  if (!s.account.entitlements.includes(feature)) throw new ApiError(403, 'AI features need CareerAgent Pro.');
  const { creditsIncluded, creditsUsed } = s.account.usage;
  const spent = Math.min(n, creditsIncluded - creditsUsed);
  if (spent <= 0) throw new ApiError(402, 'You have used all your AI credits for this period.');
  s.account = { ...s.account, usage: { ...s.account.usage, creditsUsed: creditsUsed + spent } };
  save(s);
  return { spent, creditsLeft: creditsIncluded - creditsUsed - spent };
}

/** Stable 0..99 from a string, so the same job always gets the same mock score. */
const hash100 = (str: string) => [...str].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 100;

const tryAsync = <T>(fn: () => T): Promise<T> => {
  try {
    return delay(fn(), 600);
  } catch (e) {
    return Promise.reject(e);
  }
};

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

  evaluate: ({ jobs, profile }) =>
    tryAsync(() => {
      const { spent, creditsLeft } = spend('ai_evaluate', jobs.length);
      const evaluatedAt = new Date().toISOString();
      const results = jobs.slice(0, spent).map((j) => {
        const score = 35 + Math.round(hash100(j.id) * 0.6);
        return {
          id: j.id,
          score,
          verdict: score >= 75 ? ('PASS' as const) : score >= 55 ? ('MARGINAL' as const) : ('FAIL' as const),
          reason: `Mock evaluation of ${j.title || 'this role'}: ${score >= 75 ? 'strong' : score >= 55 ? 'partial' : 'weak'} overlap with your profile.`,
          matches: profile.skills.slice(0, 3),
          gaps: score >= 75 ? [] : ['Mock gap: a skill the posting asks for'],
          evaluatedAt,
          model: 'mock',
        };
      });
      return { results, creditsLeft };
    }),

  draft: ({ kind, job, profile, question }) =>
    tryAsync(() => {
      const { creditsLeft } = spend('ai_drafts', 1);
      const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ') || 'A candidate';
      const text =
        kind === 'cold_email'
          ? `Subject: ${job.title} at ${job.company}\n\nHi,\n\n${name} here (mock draft). I would love to talk about the ${job.title} role.\n\nThanks,\n${name}`
          : kind === 'answer'
            ? `Mock answer to "${question ?? ''}" for ${job.title} at ${job.company}.`
            : `Dear ${job.company} hiring team,\n\nThis is a mock cover letter from ${name} for the ${job.title} role.\n\nSincerely,\n${name}`;
      return { kind, text, creditsLeft };
    }),

  resumeImport: ({ resumeText }) =>
    tryAsync(() => {
      const { creditsLeft } = spend('ai_resume_import', 1);
      const email = resumeText.match(/[^\s@]+@[^\s@]+\.[^\s@]+/)?.[0] ?? '';
      return {
        profile: {
          firstName: 'Mock', lastName: 'Candidate', email, phone: '', location: '',
          linkedinUrl: '', githubUrl: '', portfolioUrl: '',
          headline: 'Software Engineer (mock import)', summary: resumeText.slice(0, 200),
          skills: ['TypeScript', 'React'], keyAccomplishments: [],
          experiences: [], education: [],
        },
        creditsLeft,
      };
    }),

  getProfile: () => withState((s) => ({ profile: s.profile ?? null })),
  putProfile: (profile) => withState((s) => { s.profile = profile; return { profile }; }),
  // ponytail: the mock has no server-side matcher, so For you always falls back to in-browser evaluation.
  listMatches: () => withState(() => ({ matches: [] })),
  createNodeToken: ({ label }) =>
    withState((s) => {
      const token = { id: id('tok'), label: label || null, created_at: new Date().toISOString(), last_used_at: null };
      s.tokens = [token, ...(s.tokens ?? [])];
      return { id: token.id, token: `cat_mock_${Math.random().toString(36).slice(2, 18)}` };
    }),
  listNodeTokens: () => withState((s) => ({ tokens: s.tokens ?? [] })),
  revokeNodeToken: (tokenId) => withState((s) => { s.tokens = (s.tokens ?? []).filter((t) => t.id !== tokenId); }),
};

/** Runs `fn` on the signed-in mock state and saves it; 401 when signed out. */
function withState<T>(fn: (s: MockState) => T): Promise<T> {
  const s = load();
  if (!s.signedIn) return Promise.reject(new ApiError(401, 'Sign in first.'));
  const out = fn(s);
  save(s);
  return delay(out, 200);
}
