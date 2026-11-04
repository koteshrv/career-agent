import type { BillingInterval, Currency, Feature, PaidPlan, PlanId, Subscription } from './types';
import { PLAN_CREDITS } from './limits.ts';

export interface PlanPrice { amount: number; currency: Currency; interval: BillingInterval }

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** AI credits a month when the API does not say (GET /v1/billing/plans `credits`). */
  credits: number;
  features: string[];
  entitlements: Feature[];
  prices: PlanPrice[];
}

const n = (v: number) => v.toLocaleString('en-IN');
const CREDITS_LINE = /AI credits a month$/;

/** A plan's feature list, its credits line set to the API's number when it sends one. */
export const planFeatures = (plan: Plan, credits?: number) =>
  credits === undefined ? plan.features : plan.features.map((f) => (CREDITS_LINE.test(f) ? `${n(credits)} AI credits a month` : f));

const AI: Feature[] = ['ai_evaluate', 'ai_drafts', 'ai_resume_import'];

// Plan copy. The Pro pass has no price here: the API decides it (GET /v1/pricing), so the page never shows a number
// the server did not send. The price is the whole amount: no GST is charged.
export const PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Free',
    tagline: 'Everything that does not need AI, free forever, plus a few AI credits to try it.',
    credits: PLAN_CREDITS.free,
    entitlements: AI,
    features: [
      'Search every indexed job',
      'Filters for role, keywords, location and remote work',
      'Application pipeline and follow-up reminders, on every device',
      'Profile and one-click autofill in the extension',
      `${PLAN_CREDITS.free} AI credits a month`,
      'MCP server: search jobs from Claude, ChatGPT and other AI tools',
    ],
    prices: [],
  },
  {
    id: 'basic', // stored id; sold and shown as "Pro"
    name: 'Pro',
    tagline: 'The whole workflow: find, apply, track, tailor and autofill, with AI on every step.',
    credits: PLAN_CREDITS.basic,
    entitlements: AI,
    features: [
      'Everything in Free',
      `${n(PLAN_CREDITS.basic)} AI credits a month`,
      'Match score and fit summary for any job',
      'Cover letters, answers, outreach drafts and tailored resumes',
      'Answers to application questions in the extension',
      'Fill your profile from your resume',
      'MCP server: search jobs from Claude, ChatGPT and other AI tools',
    ],
    prices: [], // decided by the API (GET /v1/pricing, /v1/billing/plans): early-joiner price, then list; never hard-coded here
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'AI that reads every posting for you.',
    credits: PLAN_CREDITS.pro,
    entitlements: AI,
    features: [
      'Everything in Pro',
      `${n(PLAN_CREDITS.pro)} AI credits a month`,
      'Background matching: new jobs scored for you every few hours',
      'Match alerts on your phone or browser (push)',
    ],
    prices: [
      { amount: 249, currency: 'INR', interval: 'month' },
      { amount: 499, currency: 'INR', interval: 'quarter' },
    ],
  },
];

export const planById = (id: PlanId) => PLANS.find((p) => p.id === id)!;
export const planName = (id: PlanId | null | undefined) => planById(id ?? 'free').name;

/**
 * USD checkout needs Stripe, which the API does not have yet (/v1/billing/checkout
 * answers 501 for USD). Until it ships we price and charge in INR only, worldwide.
 * Flip this to true when Stripe lands; the USD prices below are already here.
 */
export const USD_BILLING_ENABLED = false;

/** The currency we can actually charge, whatever the visitor's region suggests. */
export const billableCurrency = (c: Currency): Currency => (USD_BILLING_ENABLED ? c : 'INR');

export function priceFor(plan: Plan, currency: Currency, interval: BillingInterval): PlanPrice | undefined {
  return plan.prices.find((p) => p.currency === currency && p.interval === interval);
}

/**
 * The one paid plan on sale: the Pro pass, stored as 'basic' and shown as "Pro". The older 249/499 tier (id 'pro') is
 * never offered, whatever an API still lists.
 */
export const SOLD_PLAN: PaidPlan = 'basic';

/** A plan the API sells, from GET /v1/billing/plans. `plan` is absent on an API from before the Pro pass: the old Pro. */
export interface CataloguePlan { plan?: PaidPlan; interval: BillingInterval; currency: Currency; amount: number }

/**
 * A paid plan's prices on sale in `currency`. With the API's catalogue, exactly what it lists, at its price.
 * Without one (the API failed), none: callers show no price of their own.
 */
export function offeredPrices(catalogue: CataloguePlan[] | undefined, currency: Currency, plan: PaidPlan = SOLD_PLAN): PlanPrice[] {
  const listed = catalogue?.filter((p) => p.currency === currency && (p.plan ?? 'pro') === plan)
    .map(({ amount, currency: c, interval }) => ({ amount, currency: c, interval })) ?? [];
  return listed; // a catalogue without the pass in it means it is not on sale
}

/** "a month", "every 3 months". 'year' only for subscriptions from before it was retired. */
export const PER: Record<NonNullable<Subscription['interval']>, string> = { month: 'a month', quarter: 'every 3 months', year: 'a year' };
/** "month", "3 months": what one payment covers. */
export const PERIOD: Record<NonNullable<Subscription['interval']>, string> = { month: 'month', quarter: '3 months', year: 'year' };

/** Percent saved by paying for 3 months at once instead of three monthly payments. */
export function quarterlySaving(prices: PlanPrice[]): number {
  const m = prices.find((p) => p.interval === 'month');
  const q = prices.find((p) => p.interval === 'quarter');
  return m && q ? Math.round((1 - q.amount / (m.amount * 3)) * 100) : 0;
}

/** Whole amounts print without decimals (₹299), anything else to the paise (₹12.50). */
export function formatPrice(p: PlanPrice): string {
  return new Intl.NumberFormat(p.currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency: p.currency, minimumFractionDigits: Number.isInteger(p.amount) ? 0 : 2, maximumFractionDigits: 2,
  }).format(p.amount);
}
