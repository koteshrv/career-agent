/**
 * SaaS account model shared by every auth/billing screen.
 *
 * Free: everything that does not call an AI model (search, filters, pipeline,
 * follow-ups, profile, extension autofill without AI). Pro: the AI features,
 * metered in AI credits. The server is the source of truth for plan and
 * credits; the client only reads them (see docs/SAAS_API_CONTRACT.md).
 */
export type PlanId = 'free' | 'pro';
/** The plans on sale. 'quarter' is billed every 3 months; the API lists what it sells at GET /v1/billing/plans. */
export type BillingInterval = 'month' | 'quarter';
export type Currency = 'INR' | 'USD';

/** Features the client gates. Keep in sync with the server's entitlement table. */
export type Feature =
  | 'ai_evaluate'      // Evaluate with AI / match scores
  | 'ai_drafts'        // Cover letters, answers, cold emails
  | 'ai_resume_import'; // Fill profile from resume with AI

export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  /** How the user signs in; absent when the server does not say. */
  signInMethod?: 'email' | 'google' | 'github';
  createdAt: string;
}

export interface Subscription {
  plan: PlanId;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';
  /** 'year': a plan no longer sold, kept by subscriptions that started on it. */
  interval: BillingInterval | 'year' | null;
  currency: Currency | null;
  /** ISO time the current period ends (renewal or access end after cancel). */
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Payment provider that owns the subscription. */
  provider: 'razorpay' | 'stripe' | null;
}

export interface Usage {
  /** AI credits included this period, used, and the reset time. */
  creditsIncluded: number;
  creditsUsed: number;
  resetsAt: string | null;
}

export interface Session {
  user: User;
  subscription: Subscription;
  usage: Usage;
  entitlements: Feature[];
}
