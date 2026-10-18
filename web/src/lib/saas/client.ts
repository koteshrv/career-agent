import { API_BASE_URL, type Job } from '../api';
import type { CandidateProfile } from '../../types/profile';
import type { JobEvaluation } from '../evaluations';
import type { BillingInterval, Currency, Session } from './types';

/**
 * Talks to the account endpoints described in docs/SAAS_API_CONTRACT.md.
 * Auth is an httpOnly session cookie set by the API, so requests send
 * credentials and nothing secret is ever stored in the browser.
 *
 * VITE_SAAS_MOCK=1 swaps in an in-browser mock (src/lib/saas/mock.ts) so every
 * screen can be built and reviewed before the server side exists.
 */
export interface SaasClient {
  getSession(): Promise<Session | null>;
  signInWithEmail(email: string): Promise<{ sent: true }>;           // magic link / OTP
  verifyEmailCode(email: string, code: string): Promise<Session>;
  oauthUrl(provider: 'google' | 'github', returnTo: string): string;
  signOut(): Promise<void>;
  createCheckout(input: { interval: BillingInterval; currency: Currency }): Promise<CheckoutOrder>;
  confirmCheckout(input: { orderId: string; paymentId: string; signature: string }): Promise<Session>;
  cancelSubscription(): Promise<Session>;
  resumeSubscription(): Promise<Session>;
  listInvoices(): Promise<Invoice[]>;
  deleteAccount(): Promise<void>;
  // AI (contract 6.1). 403 = needs Pro, 402 = out of credits, 502 = model failed (credits refunded).
  evaluate(input: { jobs: AiJob[]; profile: AiProfile }): Promise<{ results: JobEvaluation[]; creditsLeft: number }>;
  draft(input: AiDraftInput): Promise<{ kind: AiDraftKind; text: string; creditsLeft: number }>;
  resumeImport(input: { resumeText: string }): Promise<{ profile: ImportedProfile; creditsLeft: number }>;
  // Server-side profile, matches and self-host node tokens (career-agent-api autopilot).
  getProfile(): Promise<{ profile: ServerProfile | null }>;
  putProfile(profile: ServerProfile): Promise<{ profile: ServerProfile }>;
  listMatches(input: { limit?: number; before?: string }): Promise<{ matches: ServerMatch[] }>;
  createNodeToken(input: { label?: string }): Promise<{ id: string; token: string }>;
  listNodeTokens(): Promise<{ tokens: NodeToken[] }>;
  revokeNodeToken(id: string): Promise<void>;
}

/** What the server matches new postings against and digests by email. */
export interface ServerProfile {
  headline?: string;
  skills: string[];
  target_roles: string[];
  locations: string[];
  excludes: string[];
  country?: string;
  /** 0–100; postings below it are not matched. */
  min_score: number;
  digest_enabled: boolean;
}
/** A posting the server scored for this user. `score` is 0–100. */
export interface ServerMatch { job: Job; score: number; reason: string; scored_at: string }
export interface NodeToken { id: string; label: string | null; created_at: string; last_used_at: string | null }

/**
 * The profile the AI routes see. No CTC figures (salary history is nobody's prompt input), no resume text (it duplicates the structured fields and would blow
 * the server's 20,000-character profile cap) and no voluntary EEO answers, which have no business in
 * a scoring or drafting prompt. src/lib/saas/ai.ts does the trimming.
 */
export type AiProfile = Omit<CandidateProfile, 'resumeText' | 'resumeFileName' | 'gender' | 'veteranStatus' | 'disabilityStatus' | 'updatedAt' | 'currentCtcFixedLpa' | 'currentCtcVariableLpa' | 'expectedCtcLpa'>;

/** A job to score: full text, or just an id from the jobs index (the server fills it in). */
export interface AiJob { id: string; title?: string; company?: string; location?: string; description?: string }
export type AiDraftKind = 'cover_letter' | 'cold_email' | 'answer';
export interface AiDraftInput {
  kind: AiDraftKind;
  job: { title: string; company: string; description?: string };
  profile: AiProfile;
  /** Required when kind is 'answer'. */
  question?: string;
}
export type ImportedProfile = Pick<CandidateProfile,
  'firstName' | 'lastName' | 'email' | 'phone' | 'location' | 'linkedinUrl' | 'githubUrl' | 'portfolioUrl' |
  'headline' | 'summary' | 'skills' | 'keyAccomplishments' | 'experiences' | 'education'>;

export interface CheckoutOrder {
  provider: 'razorpay' | 'stripe';
  /** Razorpay: subscription_id or order_id for Checkout.js. Stripe: hosted checkout URL. */
  orderId: string;
  keyId?: string;
  checkoutUrl?: string;
  amount: number;
  currency: Currency;
}

export interface Invoice { id: string; date: string; amount: number; currency: Currency; status: 'paid' | 'open' | 'failed'; url: string | null }

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...(init.headers || {}) },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body?.error || `Request failed (${res.status})`);
  return body as T;
}

const http: SaasClient = {
  getSession: () => call<Session>('/v1/auth/session').catch((e) => (e instanceof ApiError && e.status === 401 ? null : Promise.reject(e))),
  // The API allows more sign-in emails per network when the bot-check JWT comes along.
  signInWithEmail: (email) => {
    const jwt = sessionStorage.getItem('careeragent_session_jwt');
    return call('/v1/auth/email/start', { method: 'POST', body: JSON.stringify({ email }), headers: jwt ? { Authorization: `Bearer ${jwt}` } : {} });
  },
  verifyEmailCode: (email, code) => call('/v1/auth/email/verify', { method: 'POST', body: JSON.stringify({ email, code }) }),
  oauthUrl: (provider, returnTo) => `${API_BASE_URL}/v1/auth/oauth/${provider}?return_to=${encodeURIComponent(returnTo)}`,
  signOut: () => call('/v1/auth/signout', { method: 'POST' }),
  createCheckout: (input) => call('/v1/billing/checkout', { method: 'POST', body: JSON.stringify(input) }),
  confirmCheckout: (input) => call('/v1/billing/confirm', { method: 'POST', body: JSON.stringify(input) }),
  cancelSubscription: () => call('/v1/billing/subscription/cancel', { method: 'POST' }),
  resumeSubscription: () => call('/v1/billing/subscription/resume', { method: 'POST' }),
  listInvoices: () => call('/v1/billing/invoices'),
  deleteAccount: () => call('/v1/account', { method: 'DELETE' }),
  evaluate: (input) => call('/v1/ai/evaluate', { method: 'POST', body: JSON.stringify(input) }),
  draft: (input) => call('/v1/ai/draft', { method: 'POST', body: JSON.stringify(input) }),
  resumeImport: (input) => call('/v1/ai/resume-import', { method: 'POST', body: JSON.stringify(input) }),
  getProfile: () => call('/v1/profile'),
  putProfile: (profile) => call('/v1/profile', { method: 'PUT', body: JSON.stringify(profile) }),
  listMatches: ({ limit = 50, before }) => call(`/v1/matches?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  createNodeToken: (input) => call('/v1/account/node-tokens', { method: 'POST', body: JSON.stringify(input) }),
  listNodeTokens: () => call('/v1/account/node-tokens'),
  revokeNodeToken: (id) => call(`/v1/account/node-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

let client: SaasClient = http;
export const saas = (): SaasClient => client;
export const setSaasClient = (c: SaasClient) => { client = c; };
export const SAAS_MOCK = import.meta.env.VITE_SAAS_MOCK === '1';
