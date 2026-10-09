import { API_BASE_URL } from '../api';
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
}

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
  signInWithEmail: (email) => call('/v1/auth/email/start', { method: 'POST', body: JSON.stringify({ email }) }),
  verifyEmailCode: (email, code) => call('/v1/auth/email/verify', { method: 'POST', body: JSON.stringify({ email, code }) }),
  oauthUrl: (provider, returnTo) => `${API_BASE_URL}/v1/auth/oauth/${provider}?return_to=${encodeURIComponent(returnTo)}`,
  signOut: () => call('/v1/auth/signout', { method: 'POST' }),
  createCheckout: (input) => call('/v1/billing/checkout', { method: 'POST', body: JSON.stringify(input) }),
  confirmCheckout: (input) => call('/v1/billing/confirm', { method: 'POST', body: JSON.stringify(input) }),
  cancelSubscription: () => call('/v1/billing/subscription/cancel', { method: 'POST' }),
  resumeSubscription: () => call('/v1/billing/subscription/resume', { method: 'POST' }),
  listInvoices: () => call('/v1/billing/invoices'),
  deleteAccount: () => call('/v1/account', { method: 'DELETE' }),
};

let client: SaasClient = http;
export const saas = (): SaasClient => client;
export const setSaasClient = (c: SaasClient) => { client = c; };
export const SAAS_MOCK = import.meta.env.VITE_SAAS_MOCK === '1';
