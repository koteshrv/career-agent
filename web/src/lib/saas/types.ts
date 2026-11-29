/**
 * SaaS account model shared by every auth/billing screen.
 *
 * Free: everything that does not call an AI model (search, filters, pipeline,
 * follow-ups, profile, extension autofill without AI). Every plan (Free, Basic,
 * Pro) has one monthly pool of AI credits; each AI call spends its weight. An
 * older API sends per-feature allowances instead, or an unweighted pool. The
 * server is the source of truth for plan and usage; the client only reads them
 * (see docs/SAAS_API_CONTRACT.md).
 */
import type { Allowance } from './limits';
export type { Allowance };

export type PlanId = 'free' | 'plus' | 'pro' | 'basic';
export type PaidPlan = Exclude<PlanId, 'free'>;
/** The plans on sale. 'quarter' is billed every 3 months; the API lists what it sells at GET /v1/billing/plans. */
export type BillingInterval = 'month' | 'quarter';
export type Currency = 'INR' | 'USD';

/** Features the client gates. Keep in sync with the server's entitlement table. */
export type Feature =
  | 'ai_evaluate'       // Evaluate with AI / match scores
  | 'ai_drafts'         // Cover letters, answers, cold emails
  | 'ai_resume_import'  // Fill profile from resume with AI
  | 'instant_alerts';   // Instant job match alerts (Pro only)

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
  /** A one-time payment: no auto-renew, the plan ends at currentPeriodEnd. Absent on an older API. */
  once?: boolean;
  /** A switch scheduled for currentPeriodEnd (Pro to Basic at renewal). Absent on an older API. */
  nextPlan?: PlanId | null;
}


/** What one call of each kind spends, in credits (GET /v1/billing/plans and the session's `weights`). */
export type CreditWeights = Record<'evaluate' | 'evaluate_bulk' | 'draft' | 'tailor' | 'resume_import' | 'answer', number>;

export interface PricingTierOffer {
  active: boolean;
}

export interface PricingTier {
  id: 'plus' | 'pro';
  name: string;
  list: number;
  price: number;
  credits: number;
  instant_alerts: boolean;
  offer: PricingTierOffer;
}

/** GET /v1/pricing (public): the price decided by the server, tiers or legacy single Pro pass, and the credit cost table. */
export interface Pricing {
  currency: 'INR';
  validity_days: number;
  tiers?: PricingTier[];
  list?: number;
  price?: number;
  early?: { active: boolean; limit: number; taken: number; left: number };
  credits?: number;
  per_action: { key: string; label: string; description: string; credits: number }[];
}

export interface Usage {
  /** This month's AI credits (may be fractional: an extension answer is 0.25). Absent on an older API. */
  credits?: {
    used: number; limit: number;
    /** Bonus credits left on top of the pool (invites); they do not reset monthly. Absent on an older API. */
    bonus?: number;
    /** When the earliest of them expires. */
    bonus_expires_at?: string | null;
  };
  weights?: CreditWeights;
  /** An older API's per-feature monthly allowances. */
  features?: Partial<Record<Allowance, { used: number; limit: number }>>;
  period_start?: string;
  resets_at?: string;
  /** The credit pool again, in the shape every API sends. */
  creditsIncluded: number;
  creditsUsed: number;
  resetsAt: string | null;
}

export interface Session {
  user: User;
  subscription: Subscription;
  usage: Usage;
  entitlements: Feature[];
  /** Set by a self-hosted server: one local user, no plan, no credits. */
  selfhost?: boolean;
  /** A self-hosted server: no credit limits. `usage` is then informational and no credits or usage UI is shown. */
  unlimited?: boolean;
}
