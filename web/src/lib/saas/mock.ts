import { ApiError, type AccountDetails, type BaseResume, type ServerScore, type CheckoutOrder, type Invoice, type SaasClient, type SavedSearch, type Follow, type AppNotification, type SearchAlert, type ServerProfile, type StoredDocument, type StoredResume, type RankAllStatus, type Candidate } from './client';
import { hasInstantAlerts, planById, priceFor } from './plans';
import { ALLOWANCE_OF, CREDIT_WEIGHTS, DOCUMENT_DAYS, DOCUMENT_LIMITS, KIND_OF, PLAN_CREDITS, RESUME_LIMITS } from './limits';
import type { BillingInterval, Currency, Feature, PaidPlan, PlanId, Pricing, Session, Usage } from './types';
import { profileResume } from '../tailoredResume';
import { DEFAULT_PROFILE } from '../../types/profile';
import type { TrackedApplication } from '../../types/tracker';
import type { SavedDraft } from '../drafts';
import { SELFHOST } from '../mode';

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
  pending: { orderId: string; plan: PaidPlan; interval: BillingInterval; currency: Currency; amount: number; once: boolean; startsAt?: string } | null;
  profile?: ServerProfile | null;
  resumes?: BaseResume[];
  documents?: StoredDocument[];
  /** AI calls per feature on `day` (YYYY-MM-DD, UTC), and tokens this month. */
  usage?: { day: string; today: Record<string, number>; month_tokens: number };
  push?: string[];
  telegram?: { username: string | null; linked_at: string } | null;
  /** This account has claimed an invite. */
  referred?: boolean;
  /** Account sync: what the API keeps in user_profile_details, user_pipeline, user_job_scores and user_drafts. */
  details?: AccountDetails | null;
  pipeline?: TrackedApplication[];
  scores?: ServerScore[];
  drafts?: SavedDraft[];
  rankAll?: RankAllStatus & {
    daily_count?: number;
    last_day?: string;
  };
  candidates?: Candidate[];
}

/**
 * Mock AI caps. Set localStorage `careeragent-saas-mock-paused` to 1 to get 503 ai_paused on every AI call.
 * Set `careeragent-saas-mock-no-ext-token` to 1 for an API without POST /v1/auth/extension-token (404).
 * Set `careeragent-saas-mock-tg-blocked` to 1 for a linked Telegram chat that blocked the bot.
 * Set `careeragent-saas-mock-referrals` to a number for that many friends joined through the invite link this month.
 * ponytail: files live in memory only (localStorage cannot hold several PDFs); after a reload a download is a stub PDF.
 */
const AI_LIMITS = { pro: { today: { evaluate: 200, draft: 30, resume_import: 5 }, month_tokens: 2_000_000 }, free: { today: { evaluate: 10, draft: 5, resume_import: 3 }, month_tokens: 200_000 } };
/** The API's default monthly credit pool (career-agent-api src/saas/credits.ts). */
function freshUsage(plan: PlanId, resetsAt: string): Usage {
  const limit = PLAN_CREDITS[plan];
  return {
    credits: { used: 0, limit }, weights: CREDIT_WEIGHTS,
    period_start: new Date().toISOString(), resets_at: resetsAt,
    creditsIncluded: limit, creditsUsed: 0, resetsAt,
  };
}
const nextUtcMonth = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString();
const FEATURE_KEY: Record<Feature, keyof typeof AI_LIMITS.pro.today> = { ai_evaluate: 'evaluate', ai_drafts: 'draft', ai_resume_import: 'resume_import', instant_alerts: 'evaluate' };
const files = new Map<string, Blob>();
const STUB_PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
const fileOf = (fileId: string) => delay(files.get(fileId) ?? new Blob([STUB_PDF], { type: 'application/pdf' }), 150);
const planOf = (s: MockState): PlanId => s.account?.subscription.plan ?? 'free';
/** Basic and Plus pay, so they get the paid AI caps, as on the API. */
const capsOf = (s: MockState) => AI_LIMITS[planOf(s) === 'free' ? 'free' : 'pro'];
const RANK: Record<PlanId, number> = { free: 0, plus: 1, basic: 2, pro: 2 };
const nextUtcMidnight = () => new Date(new Date().setUTCHours(24, 0, 0, 0)).toISOString();
// A real P-256 public key, so PushManager.subscribe accepts it; nothing holds the private half.
const MOCK_VAPID = 'BFHpi0MfqNE0fcoXqSYths41qkD0yDDqjZMaQQIb0aQ25NfHSRfHWZbUDtGu8KByl3a3TO3KydovVZrYpUPhx4c';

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
    subscription: { plan: 'free', status: 'none', interval: null, currency: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, provider: null, once: false, nextPlan: null },
    usage: freshUsage('free', nextUtcMonth()),
    entitlements: [...planById('pro').entitlements],
  };
}

function selfhostSession(): Session {
  const s = load();
  if (!s.account?.selfhost) {
    const free = freeSession('local@selfhost.invalid', 'Local user');
    s.account = { ...free, selfhost: true, unlimited: true, subscription: { ...free.subscription, plan: 'pro', status: 'active' }, usage: freshUsage('pro', nextUtcMonth()) };
  }
  s.signedIn = true;
  save(s);
  return s.account;
}

function signIn(email: string, name: string | null): Session {
  const s = load();
  if (!s.account || s.account.user.email !== email) {
    s.account = freeSession(email, name);
    s.invoices = [];
    s.referred = false;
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
 * Mock AI metering: 401 signed out, 403 without the feature, 402 out_of_credits {needed, left} when not even one call
 * fits at its weight (a stored account from an older mock: allowance_exhausted per feature); otherwise spends what fits
 * of `n` calls. `kind` overrides the weight (tailor spends 3).
 */
function spend(feature: Feature, n: number, kind = KIND_OF[feature]): { spent: number; creditsLeft: number } {
  const s = load();
  if (!s.signedIn || !s.account) throw new ApiError(401, 'Sign in to use AI features.');
  if (!s.account.entitlements.includes(feature)) throw new ApiError(403, 'AI features need CareerAgent Pro.');
  if (localStorage.getItem('careeragent-saas-mock-paused') === '1') throw new ApiError(503, 'AI is paused.', { code: 'ai_paused' });
  const day = new Date().toISOString().slice(0, 10);
  const u = s.usage?.day === day ? s.usage : { day, today: {}, month_tokens: s.usage?.month_tokens ?? 0 };
  const k = FEATURE_KEY[feature];
  const cap = capsOf(s);
  if ((u.today[k] ?? 0) + 1 > cap.today[k]) throw new ApiError(429, 'Daily AI limit reached.', { code: 'ai_limit', scope: 'daily', resets_at: nextUtcMidnight() });
  if (u.month_tokens >= cap.month_tokens) throw new ApiError(429, 'Monthly AI budget used.', { code: 'ai_limit', scope: 'monthly', resets_at: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString() });
  const { creditsIncluded, creditsUsed, features, credits } = s.account.usage;
  if (credits) {
    const w = CREDIT_WEIGHTS[kind];
    const poolLeft = Math.max(0, credits.limit - credits.used);
    const left = poolLeft + (credits.bonus ?? 0);
    const spent = Math.min(n, Math.floor(left / w + 1e-9));
    const resetsAt = s.account.usage.resets_at ?? s.account.usage.resetsAt;
    if (spent <= 0) throw new ApiError(402, `This needs ${w} AI credit${w === 1 ? '' : 's'} and you have ${left} left.`, { code: 'out_of_credits', needed: w, left, resetsAt });
    // The pool first, then the bonus, as on the API.
    const fromPool = Math.min(poolLeft, spent * w);
    const used = credits.used + fromPool;
    const bonus = credits.bonus === undefined ? undefined : credits.bonus - (spent * w - fromPool);
    s.account = { ...s.account, usage: { ...s.account.usage, credits: { ...credits, used, ...(bonus === undefined ? {} : { bonus }) }, creditsUsed: used } };
    s.usage = { ...u, today: { ...u.today, [k]: (u.today[k] ?? 0) + spent }, month_tokens: u.month_tokens + spent * 1_800 };
    save(s);
    return { spent, creditsLeft: left - spent * w };
  }
  const allowance = ALLOWANCE_OF[feature];
  const f = features?.[allowance];
  if (f) {
    const spent = Math.min(n, f.limit - f.used);
    const resetsAt = s.account.usage.resets_at ?? s.account.usage.resetsAt;
    if (spent <= 0) throw new ApiError(402, 'You have used this allowance.', { code: 'allowance_exhausted', feature: allowance, limit: f.limit, resetsAt });
    s.account = { ...s.account, usage: { ...s.account.usage, creditsUsed: creditsUsed + spent, features: { ...features, [allowance]: { ...f, used: f.used + spent } } } };
    s.usage = { ...u, today: { ...u.today, [k]: (u.today[k] ?? 0) + spent }, month_tokens: u.month_tokens + spent * 1_800 };
    save(s);
    return { spent, creditsLeft: f.limit - f.used - spent };
  }
  const spent = Math.min(n, creditsIncluded - creditsUsed);
  if (spent <= 0) throw new ApiError(402, 'You have used all your AI credits for this period.');
  s.account = { ...s.account, usage: { ...s.account.usage, creditsUsed: creditsUsed + spent } };
  s.usage = { ...u, today: { ...u.today, [k]: (u.today[k] ?? 0) + spent }, month_tokens: u.month_tokens + spent * 1_800 };
  save(s);
  return { spent, creditsLeft: creditsIncluded - creditsUsed - spent };
}

/** Stable 0..99 from a string, so the same job always gets the same mock score. */
const hash100 = (str: string) => [...str].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 100;

/** A stored resume as GET /v1/resumes lists it: without its content. */
const summaryOf = ({ data: _d, tex: _t, text: _x, ...r }: BaseResume): StoredResume => r;

const tryAsync = <T>(fn: () => T): Promise<T> => {
  try {
    return delay(fn(), 600);
  } catch (e) {
    return Promise.reject(e);
  }
};

let searches: SavedSearch[] = [];
let follows: Follow[] = [];
let alerts: SearchAlert[] = [];
const minAgo = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
let notes: AppNotification[] = [
  { id: 'n1', kind: 'alert', title: '3 new matches', body: 'Razorpay SDE-2 (88), Zeta Backend (81)', link: '/matches', created_at: minAgo(12), viewed_at: null, clicked_at: null },
  { id: 'n2', kind: 'platform', title: 'Scheduled maintenance', body: 'The site is read-only for ten minutes on Sunday at 02:00 IST.', link: null, created_at: minAgo(180), viewed_at: null, clicked_at: null },
  { id: 'n3', kind: 'suggestion', title: 'Add your resume', body: 'Ranking by your own skills works best with a resume on your profile.', link: '/profile', created_at: minAgo(60 * 30), viewed_at: minAgo(60 * 29), clicked_at: null },
];
const unread = () => notes.filter((n) => !n.viewed_at).length;

/** Push state as the API reports it: Pro needs Telegram (never linked in the mock), everyone else needs Pro. */
const pushState = (push: boolean) => ({
  push, push_enabled: false,
  push_reason: (planOf(load()) === 'pro' ? 'telegram_not_linked' : 'upgrade_required') as 'upgrade_required' | 'telegram_not_linked',
});
const fresh = () => { const t = new Date().toISOString(); return { last_seen_at: t, created_at: t, new_count: 3, new_count_capped: false }; };
const limit409 = () => new ApiError(409, 'limit_reached', { code: 'limit_reached' });

export const mockClient: SaasClient = {
  // In memory only: gone on reload.
  listSearches: () => delay({ searches: [...searches], max: 20 }),
  saveSearch: (name, params) => {
    const s = { id: crypto.randomUUID(), name: name ?? null, params, created_at: new Date().toISOString() };
    searches.unshift(s);
    return delay(s);
  },
  deleteSearch: (id) => {
    searches = searches.filter((s) => s.id !== id);
    return delay(undefined);
  },
  listFollows: () => delay({ follows: [...follows], max: 10 }),
  followCompany: (company, push = true) => {
    const old = follows.find((f) => f.company.toLowerCase() === company.toLowerCase());
    if (old) { Object.assign(old, pushState(push)); return delay({ ...old }); }
    if (follows.length >= 10) return Promise.reject(limit409());
    const f: Follow = { id: crypto.randomUUID(), company, ...pushState(push), ...fresh() };
    follows.unshift(f);
    return delay({ ...f });
  },
  unfollow: (id) => { follows = follows.filter((f) => f.id !== id); return delay(undefined); },
  markFollowSeen: (id) => { const f = follows.find((x) => x.id === id); if (f) Object.assign(f, { new_count: 0, new_count_capped: false, last_seen_at: new Date().toISOString() }); return delay(undefined); },
  listNotifications: () => delay({ notifications: notes.map((n) => ({ ...n })), unread: unread() }),
  notificationsUnread: () => delay({ unread: unread() }),
  markNotification: (id, as) => {
    const n = notes.find((x) => x.id === id);
    if (n) { n.viewed_at ??= new Date().toISOString(); if (as === 'clicked') n.clicked_at ??= n.viewed_at; }
    return delay(undefined);
  },
  markAllNotificationsRead: () => { notes.forEach((n) => { n.viewed_at ??= new Date().toISOString(); }); return delay(undefined); },
  listSearchAlerts: () => delay({ alerts: [...alerts], max: 5 }),
  createSearchAlert: (name, params, push = true) => {
    if (alerts.length >= 5) return Promise.reject(limit409());
    const a: SearchAlert = { id: crypto.randomUUID(), name: name ?? null, params, ...pushState(push), ...fresh(), new_count: 0 };
    alerts.unshift(a);
    return delay({ ...a });
  },
  updateSearchAlert: (id, patch) => {
    const a = alerts.find((x) => x.id === id);
    if (!a) return Promise.reject(new ApiError(404, 'Not found'));
    if (patch.name !== undefined) a.name = patch.name;
    if (patch.push !== undefined) Object.assign(a, pushState(patch.push));
    return delay({ ...a });
  },
  deleteSearchAlert: (id) => { alerts = alerts.filter((a) => a.id !== id); return delay(undefined); },
  markSearchAlertSeen: (id) => { const a = alerts.find((x) => x.id === id); if (a) Object.assign(a, { new_count: 0, new_count_capped: false, last_seen_at: new Date().toISOString() }); return delay(undefined); },
  getSession: () => {
    // Self-hosted: the local user is always signed in, on a plan with no limits.
    if (SELFHOST) return delay(selfhostSession(), 100);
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

  getPricing: () => delay<Pricing>({
    currency: 'INR', validity_days: 30,
    price: 149, credits: PLAN_CREDITS.pro, instant_alerts: true,
    per_action: [
      { key: 'score', label: 'Match score', description: 'How well one job fits your profile.', credits: CREDIT_WEIGHTS.evaluate },
      { key: 'tailor', label: 'Tailored resume', description: 'Your resume rewritten for one job, with AI chat edits on that draft included.', credits: CREDIT_WEIGHTS.tailor },
      { key: 'draft', label: 'Cover letter or cold email', description: 'A draft for one job.', credits: CREDIT_WEIGHTS.draft },
      { key: 'answer', label: 'Extension answer', description: 'One application question answered.', credits: CREDIT_WEIGHTS.answer },
    ],
  }, 100),

  // On sale: Pro only, in INR; the price is the whole amount.
  listPlans: () => delay({
    plans: [{ plan: 'pro' as const, amount: 149, currency: 'INR' as const, interval: 'month' as const }],
    credits: { ...PLAN_CREDITS },
    weights: CREDIT_WEIGHTS,
    free_credits: PLAN_CREDITS.free,
  }, 150),

  createCheckout: (input) => mockCheckout(input, false),
  changePlan: (input) => mockCheckout(input, true),

  confirmCheckout: ({ orderId }) =>
    withAccount((a, s) => {
      const p = s.pending;
      if (!p || p.orderId !== orderId) throw new ApiError(400, 'Unknown order.');
      s.pending = null;
      // A switch to Basic at renewal: authorised now, charged when Pro ends.
      if (p.startsAt) return { ...a, subscription: { ...a.subscription, cancelAtPeriodEnd: true, nextPlan: p.plan } };
      const end = new Date();
      end.setMonth(end.getMonth() + (p.interval === 'quarter' ? 3 : 1));
      // Credits reset monthly on every plan, 3-month and one-time periods too.
      const resetsAt = new Date(new Date().setMonth(new Date().getMonth() + 1)).toISOString();
      s.invoices.unshift({ id: id('inv'), date: new Date().toISOString(), amount: p.amount, currency: p.currency, status: 'paid', url: null });
      return {
        ...a,
        subscription: {
          plan: p.plan, status: 'active', interval: p.interval, currency: p.currency, currentPeriodEnd: end.toISOString(),
          cancelAtPeriodEnd: p.once, provider: 'razorpay', once: p.once, nextPlan: null,
        },
        usage: freshUsage(p.plan, resetsAt),
        entitlements: [...planById(p.plan).entitlements],
      };
    }),

  cancelSubscription: () =>
    withAccount((a) => {
      if (a.subscription.plan === 'free' || a.subscription.once) throw new ApiError(400, 'No active subscription.');
      return { ...a, subscription: { ...a.subscription, cancelAtPeriodEnd: true } };
    }),

  listInvoices: () => {
    const s = load();
    return s.signedIn ? delay(s.invoices) : Promise.reject(new ApiError(401, 'Sign in first.'));
  },

  deleteAccount: (confirm) => {
    const email = load().account?.user.email;
    if (!email || confirm.trim().toLowerCase() !== email.toLowerCase()) return Promise.reject(new ApiError(400, 'Type your account email to confirm.'));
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
      // As on the API, the account keeps the scores (GET /v1/scores).
      void withState((st) => {
        st.scores = [...results.map((r) => ({ id: r.id, score: r.score, verdict: r.verdict, reason: r.reason, matches: r.matches, gaps: r.gaps, scoredAt: evaluatedAt })), ...(st.scores ?? []).filter((x) => !results.some((r) => r.id === x.id))];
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
          : kind === 'referral'
            ? `Hi,\n\nI am ${name}, applying for the ${job.title} role at ${job.company} (mock draft). Would you be open to referring me?\n\nThanks,\n${name}`
            : kind === 'answer'
            ? `Mock answer to "${question ?? ''}" for ${job.title} at ${job.company}.`
            : `Dear ${job.company} hiring team,\n\nThis is a mock cover letter from ${name} for the ${job.title} role.\n\nSincerely,\n${name}`;
      return { kind, text, creditsLeft };
    }),

  draftAnswer: ({ question, job }) =>
    tryAsync(() => {
      if (!load().signedIn) throw new ApiError(401, 'Sign in to use AI features.');
      return { answer: `Mock answer to "${question}" for ${job.title} at ${job.company}: I led a payments migration that cut checkout errors by a third, and this role builds on exactly that.`, grounded: true, notes: '' };
    }),

  structureResume: (resumeId) =>
    withState((s) => {
        const { creditsLeft } = spend('ai_resume_import', 1);
        const r = s.resumes?.find((x) => x.id === resumeId);
        if (!r) throw new ApiError(404, 'That resume does not exist.', { code: 'not_found' });
        r.data = { name: 'Mock Candidate', headline: '', contact: [], summary: 'Mock sections.', skills: ['TypeScript'], experience: [{ company: 'Acme', title: 'Engineer', location: '', start: '2020', end: 'Present', bullets: ['Built things.'] }], education: [], sections: [], details: [], template: 'classic', paper: 'a4' };
        r.has_data = true;
        return { resume_id: resumeId, has_data: true, creditsLeft };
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

  // Set localStorage `careeragent-saas-mock-no-tailor` to 1 for an API without the tailor and render routes (404).
  tailor: ({ job, profile, resume_id, base, tex }) =>
    localStorage.getItem('careeragent-saas-mock-no-tailor') === '1'
      ? delay(null, 150).then(() => Promise.reject(new ApiError(404, 'Not found')))
      : tryAsync(() => {
        const stored = resume_id ? load().resumes?.find((r) => r.id === resume_id) : undefined;
        if (resume_id && !stored) throw new ApiError(404, 'That resume could not be found.', { code: 'not_found' });
        if (stored && !stored.tex && !stored.data) throw new ApiError(400, 'This resume has not been read into sections yet.', { code: 'needs_structure' });
        const { creditsLeft } = spend('ai_drafts', 1, 'tailor');
        const source = stored?.tex ?? tex;
        const chat = { draft_token: `mock.${job.title.length}.${Date.now()}`, chat_turns: 50 };
        if (source) return { tex: source, resume_id, edits: [], changes: [], rejected: [], notes: ['Mock: the LaTeX comes back as it was'], ...chat, creditsLeft };
        const resume = stored?.data ?? base ?? profileResume({ ...DEFAULT_PROFILE, ...profile });
        const summary = `Mock summary aimed at ${job.title} at ${job.company}.`;
        return {
          resume: { ...resume, summary }, resume_id,
          edits: [{ kind: 'summary' as const, where: 'Summary', before: resume.summary, after: summary }],
          changes: ['Rewrote the summary for this job.'], rejected: ['Skill not added: Kubernetes (your resume does not mention it).'], notes: [], ...chat, creditsLeft,
        };
      }),
  // Mock: shortens the summary, or drops the last bullet of the first role when asked to remove something. Free.
  // localStorage `careeragent-saas-mock-chat` = 'invalid' or 'limit' answers 403 draft_token_invalid or 429 chat_limit.
  resumeChat: ({ draft_token, resume, tex, messages }) =>
    tryAsync(() => {
      const fail = localStorage.getItem('careeragent-saas-mock-chat');
      if (fail === 'invalid' || !draft_token.startsWith('mock.')) throw new ApiError(403, 'This draft can no longer be edited in chat. Tailor it again for a fresh draft.', { code: 'draft_token_invalid' });
      if (fail === 'limit') throw new ApiError(429, 'This draft has used its 50 AI edits. Tailor again for a fresh draft.', { code: 'chat_limit' });
      const ask = messages[messages.length - 1]?.content ?? '';
      const turns_left = 50 - messages.filter((m) => m.role === 'user').length;
      if (tex !== undefined) return { reply: 'Mock: the LaTeX comes back as it was.', tex, edits: [], changes: [], rejected: [], warnings: [], turns_left };
      const r = resume!;
      const role = r.experience[0];
      if (/drop|remove|delete/i.test(ask) && role?.bullets.length) {
        const gone = role.bullets[role.bullets.length - 1];
        return {
          reply: `Removed the last bullet under ${role.title}.`,
          resume: { ...r, experience: r.experience.map((e, i) => (i === 0 ? { ...e, bullets: e.bullets.slice(0, -1) } : e)) },
          edits: [{ kind: 'remove' as const, where: `${role.title}, ${role.company}`, before: gone, after: '' }],
          changes: [`Removed a bullet under ${role.title}.`], rejected: [], warnings: [], turns_left,
        };
      }
      const summary = r.summary.split(/(?<=\.)\s+/)[0] || r.summary;
      return {
        reply: 'I cut the summary to its first sentence and moved TypeScript to the front of your skills.',
        resume: { ...r, summary, skills: ['TypeScript', ...r.skills.filter((s) => s !== 'TypeScript')] },
        edits: [{ kind: 'summary' as const, where: 'Summary', before: r.summary, after: summary }, { kind: 'skills' as const, where: 'Skills', before: r.skills.join(', '), after: '' }],
        changes: ['Shortened the summary to one sentence.', 'Moved TypeScript to the front of your skills.'],
        rejected: ['Not added: "10 years" (your resume does not say how many years).'],
        warnings: [{ where: 'Summary', claim: 'led', kind: 'term' as const, reason: 'Mock warning' }], turns_left,
      };
    }),
  matchEvidence: ({ job }) =>
    tryAsync(() => {
      const { creditsLeft } = spend('ai_evaluate', 1, 'evaluate');
      return {
        requirements: [
          { requirement: `Experience relevant to ${job.title}`, importance: 'must' as const, status: 'met' as const, evidence: 'Mock evidence from your resume', verified: true },
          { requirement: 'Kubernetes', importance: 'must' as const, status: 'missing' as const, evidence: '', verified: false },
        ],
        ats: { score: 50, matched: ['TypeScript'], missing: ['Kubernetes'] },
        gaps: { missing_must: ['Kubernetes'], partial: [], missing_keywords: ['Kubernetes'] },
        creditsLeft,
      };
    }),
  renderResume: (_resume, format) =>
    localStorage.getItem('careeragent-saas-mock-no-tailor') === '1'
      ? delay(null, 150).then(() => Promise.reject(new ApiError(404, 'Not found')))
      : delay(format === 'tex' ? new Blob(['\\documentclass{article}\\begin{document}Mock\\end{document}\n'], { type: 'application/x-tex' }) : new Blob([STUB_PDF], { type: 'application/pdf' }), 300),
  renderLatex: (tex) =>
    /\\(write18|input|include)\b/.test(tex)
      ? delay(null, 150).then(() => Promise.reject(new ApiError(400, '\\input is not allowed here (line 1).', { code: 'invalid_latex' })))
      : delay(new Blob([STUB_PDF], { type: 'application/pdf' }), 400),

  getProfile: () => withState((s) => ({ profile: s.profile ?? null })),
  putProfile: (profile) => withState((s) => { s.profile = profile; return { profile }; }),
  // ponytail: the mock has no server-side matcher, so For you always falls back to in-browser evaluation.
  listMatches: () => withState(() => ({ matches: [] })),
  listCandidates: () => withState((s) => ({ mode: s.rankAll?.state === 'ready' ? ('exact' as const) : ('keyword' as const), candidates: s.candidates ?? [] })),
  rankAll: () =>
    withState((s) => {
      const plan = planOf(s);
      if (localStorage.getItem('careeragent-saas-mock-builder-busy') === '1') {
        throw new ApiError(429, 'busy, try again in a minute', { code: 'builder_busy' });
      }
      const day = new Date().toISOString().slice(0, 10);
      const count = s.rankAll?.last_day === day ? (s.rankAll.daily_count ?? 0) : 0;
      const limit = plan === 'pro' ? 50 : 10;
      if (count >= limit || localStorage.getItem('careeragent-saas-mock-rank-all-daily') === '1') {
        throw new ApiError(429, `Daily rank-all limit reached (${limit} builds per 24 hours).`, { code: 'daily_limit' });
      }
      if (s.rankAll?.state === 'running') {
        throw new ApiError(409, 'A ranking build is already in progress for your account.', { code: 'conflict' });
      }
      const started_at = new Date().toISOString();
      const status: RankAllStatus = {
        state: 'running',
        mode: plan === 'pro' ? 'exact' : 'skill_overlap',
        started_at,
        finished_at: null,
        ranked: null,
        depth: 3000,
        progress: { scanned: 450, total_estimate: 2400 },
      };
      s.rankAll = {
        ...status,
        daily_count: count + 1,
        last_day: day,
      };
      setTimeout(() => {
        try {
          const cur = load();
          if (cur.rankAll?.state === 'running') {
            cur.rankAll.state = 'ready';
            cur.rankAll.finished_at = new Date().toISOString();
            cur.rankAll.ranked = 142;
            cur.rankAll.progress = { scanned: 2400, total_estimate: 2400 };
            save(cur);
          }
        } catch { /* storage or parse error */ }
      }, 3000);
      return status;
    }),
  rankAllStatus: () =>
    withState((s) => {
      return (
        s.rankAll ?? {
          state: 'idle',
          started_at: null,
          finished_at: null,
          ranked: null,
          depth: 3000,
          progress: null,
        }
      );
    }),
  estimateMatches: () => withState(() => ({ estimates: {} })),
  getProfileDetails: () => withState((s) => ({ details: s.details ?? null, updated_at: null })),
  putProfileDetails: (details) => withState((s) => { s.details = details; return { details }; }),
  listPipeline: () => withState((s) => ({ items: s.pipeline ?? [] })),
  putPipelineItem: (item) => withState((s) => { s.pipeline = [item, ...(s.pipeline ?? []).filter((a) => a.id !== item.id)]; return { item }; }),
  deletePipelineItem: (id) => withState((s) => { s.pipeline = (s.pipeline ?? []).filter((a) => a.id !== id); }),
  listScores: () => withState((s) => ({ scores: s.scores ?? [] })),
  listDrafts: () => withState((s) => ({ drafts: s.drafts ?? [] })),
  putDraft: (draft) => withState((s) => { s.drafts = [draft, ...(s.drafts ?? []).filter((d) => d.key !== draft.key)].slice(0, 24); return {}; }),
  importAccount: (body) => withState((s) => {
    const add = <T>(have: T[] | undefined, more: T[] | undefined, id: (x: T) => string) => [...(have ?? []), ...(more ?? []).filter((m) => !(have ?? []).some((h) => id(h) === id(m)))];
    const details = !s.details && Boolean(body.details);
    if (details) s.details = body.details;
    s.pipeline = add(s.pipeline, body.pipeline, (a) => a.id);
    s.scores = add(s.scores, body.scores?.map((x) => ({ ...x, reason: x.reason ?? '', matches: x.matches ?? [], gaps: x.gaps ?? [], scoredAt: x.scoredAt ?? new Date().toISOString() })), (x) => x.id);
    s.drafts = add(s.drafts, body.drafts, (d) => d.key);
    return { details, pipeline: body.pipeline?.length ?? 0, scores: body.scores?.length ?? 0, drafts: body.drafts?.length ?? 0, answers: body.answers?.length ?? 0 };
  }),
  exportAccount: () => withState((s) => new Blob([JSON.stringify({ exported_at: new Date().toISOString(), account: s.account?.user, profile_details: s.details, pipeline: s.pipeline, drafts: s.drafts, scores: s.scores }, null, 2)], { type: 'application/json' })),
  extensionToken: () =>
    localStorage.getItem('careeragent-saas-mock-no-ext-token') === '1'
      ? delay(null, 150).then(() => Promise.reject(new ApiError(404, 'Not found')))
      : withState(() => ({ token: `cae_mock_${Math.random().toString(36).slice(2, 18)}`, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() })),

  listResumes: () => withState((s) => ({ resumes: (s.resumes ?? []).map(summaryOf) })),
  uploadResume: async ({ file, text, name }) => {
    const tex = /\.tex$/i.test(file.name) ? await file.text() : null;
    return withState((s) => {
        const list = s.resumes ?? [];
        const limit = RESUME_LIMITS[planOf(s)];
        if (!/\.(pdf|docx|txt|md|tex)$/i.test(file.name)) throw new ApiError(415, 'Upload a PDF, a Word file (.docx), plain text (.txt, .md) or LaTeX (.tex).', { code: 'not_pdf' });
        if (file.size > 2 * 1024 * 1024) throw new ApiError(413, 'Keep the file under 2 MB.');
        if (!text.trim()) throw new ApiError(400, 'No text came with the file.');
        if (list.length >= limit) throw new ApiError(409, 'Resume limit reached.', { code: 'resume_limit', limit });
        const resume: BaseResume = {
          id: id('res'), name: name || file.name.replace(/\.[a-z0-9]+$/i, ''), filename: file.name, content_type: tex ? 'application/x-tex' : file.type || 'application/pdf',
          size: file.size, is_primary: list.length === 0, has_data: false, created_at: new Date().toISOString(), data: null, tex, text,
        };
        files.set(resume.id, file);
        s.resumes = [resume, ...list];
        return { resume: summaryOf(resume) };
      });
  },
  getResume: (resumeId) =>
    withState((s) => {
      const r = s.resumes?.find((x) => x.id === resumeId);
      if (!r) throw new ApiError(404, 'That resume does not exist.', { code: 'not_found' });
      return { resume: r };
    }),
  updateResume: (resumeId, patch) =>
    withState((s) => {
      const r = s.resumes?.find((x) => x.id === resumeId);
      if (!r) throw new ApiError(404, 'That resume does not exist.', { code: 'not_found' });
      if (patch.name !== undefined) r.name = patch.name;
      if (patch.data !== undefined) { r.data = patch.data; r.has_data = patch.data !== null; }
      return { resume: summaryOf(r) };
    }),
  resumeFile: (resumeId) => fileOf(resumeId),
  setPrimaryResume: (resumeId) => withState((s) => { s.resumes = (s.resumes ?? []).map((r) => ({ ...r, is_primary: r.id === resumeId })); return {}; }),
  deleteResume: (resumeId) =>
    withState((s) => {
      const left = (s.resumes ?? []).filter((r) => r.id !== resumeId);
      if (left.length && !left.some((r) => r.is_primary)) left[0] = { ...left[0], is_primary: true };
      s.resumes = left;
      files.delete(resumeId);
    }),
  listDocuments: () => withState((s) => ({ documents: s.documents ?? [] })),
  uploadDocument: ({ file, filename, kind, company, title }) =>
    withState((s) => {
      const now = new Date();
      const document: StoredDocument = { id: id('doc'), filename, kind, size: file.size, company: company ?? null, title: title ?? null, created_at: now.toISOString(), expires_at: new Date(now.getTime() + DOCUMENT_DAYS * 86_400_000).toISOString() };
      files.set(document.id, file);
      // Retention: the newest N for the plan; older ones drop off.
      s.documents = [document, ...(s.documents ?? [])].slice(0, DOCUMENT_LIMITS[planOf(s)]);
      return { document };
    }),
  documentFile: (docId) => fileOf(docId),
  deleteDraft: (key) => withState((s) => { s.drafts = (s.drafts ?? []).filter((d) => d.key !== key); }),
  deleteDocument: (docId) => withState((s) => { s.documents = (s.documents ?? []).filter((d) => d.id !== docId); files.delete(docId); }),
  aiUsage: () =>
    withState((s) => {
      const day = new Date().toISOString().slice(0, 10);
      return { plan: planOf(s), usage: s.account?.usage, today: s.usage?.day === day ? s.usage.today : {}, month_tokens: s.usage?.month_tokens ?? 0, limits: capsOf(s) };
    }),
  pushKey: () => withState(() => ({ publicKey: MOCK_VAPID })),
  pushSubscribe: ({ endpoint }) => withState((s) => { s.push = [...new Set([...(s.push ?? []), endpoint])]; return {}; }),
  pushUnsubscribe: (endpoint) => withState((s) => { s.push = (s.push ?? []).filter((e) => e !== endpoint); return {}; }),
  // Set localStorage `careeragent-saas-mock-store-url` to a URL to mock a published extension.
  publicConfig: () => withState(() => {
    const storeUrl = localStorage.getItem('careeragent-saas-mock-store-url');
    return { extension: { id: 'flinemhgajjplodcfjnplecffnilcnoi', ...(storeUrl ? { storeUrl } : {}) } };
  }),
  telegramStatus: () => withState((s) => ({ available: true, linked: Boolean(s.telegram), blocked: Boolean(s.telegram) && localStorage.getItem('careeragent-saas-mock-tg-blocked') === '1', username: s.telegram?.username ?? null, linked_at: s.telegram?.linked_at ?? null })),
  // ponytail: no bot to tap Start in, so the mock links at once and the link goes nowhere useful.
  telegramLink: () => withState((s) => {
    if (!hasInstantAlerts(planOf(s))) throw new ApiError(403, 'Telegram alerts need CareerAgent Pro.', { code: 'upgrade_required' });
    s.telegram = { username: 'mock_user', linked_at: new Date().toISOString() };
    return { url: 'https://t.me/CareerAgentAlertsBot?start=mock' };
  }),
  telegramUnlink: () => withState((s) => { s.telegram = null; }),
  telegramTest: async () => undefined,

  myInviteLink: async () => ({ code: 'abc123defg', url: 'https://careeragent.fyi/r/abc123defg', invited: 3, joined: 1, credits_earned: 20, invitee_credits: 20, inviter_credits: 20, cap_credits: 50 }),
  refLinkInfo: async () => ({ valid: true, credits: 20, by_friend: true }),
  redeemRefLink: async () => ({ ok: true as const, credits: 20, by_friend: true }),
};

/** The API's checkout and change-plan rules: Free buys any plan, a paid plan moves up through checkout, down only by change-plan. */
function mockCheckout({ plan = 'pro', interval, currency, mode }: Parameters<SaasClient['createCheckout']>[0], change: boolean): Promise<CheckoutOrder> {
  const s = load();
  if (!s.signedIn || !s.account) return Promise.reject(new ApiError(401, 'Sign in first.'));
  const amount = 149;
  const price = priceFor(planById(plan), currency, interval) ?? { amount, currency, interval };
  if (!price) return Promise.reject(new ApiError(400, 'That plan is not available.'));
  const sub = s.account.subscription;
  const down = RANK[plan] < RANK[sub.plan];
  if (sub.plan !== 'free' && !(RANK[plan] > RANK[sub.plan] || (change && down))) {
    return Promise.reject(new ApiError(409, `You already have ${planById(sub.plan).name}.`, { code: 'already_subscribed' }));
  }
  if (change && sub.plan === 'free') return Promise.reject(new ApiError(400, 'There is no plan to change.', { code: 'no_subscription' }));
  const once = mode === 'once';
  const startsAt = down ? sub.currentPeriodEnd ?? undefined : undefined;
  const order: CheckoutOrder = {
    provider: 'razorpay', orderId: id(once ? 'order' : 'sub'), keyId: 'rzp_test_mock', amount: price.amount, currency, plan,
    mode: once ? 'once' : 'subscription', ...(startsAt ? { startsAt } : {}),
  };
  s.pending = { orderId: order.orderId, plan, interval, currency, amount: price.amount, once, startsAt };
  save(s);
  return delay(order);
}

/** Runs `fn` on the signed-in mock state and saves it; 401 when signed out. */
function withState<T>(fn: (s: MockState) => T): Promise<T> {
  const s = load();
  if (!s.signedIn) return Promise.reject(new ApiError(401, 'Sign in first.'));
  try {
    const out = fn(s);
    save(s);
    return delay(out, 200);
  } catch (e) {
    return delay(null, 200).then(() => Promise.reject(e));
  }
}
