import type { Allowances, BillingInterval, Currency, Feature, PlanId, Subscription } from './types';

export interface PlanPrice { amount: number; currency: Currency; interval: BillingInterval }

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** An older API's monthly AI credits (one credit = one AI evaluation or draft). A newer API sends allowances. */
  credits: number;
  features: string[];
  entitlements: Feature[];
  prices: PlanPrice[];
}

const n = (v: number) => v.toLocaleString('en-IN');
/** "600 job match evaluations, 60 drafts, 500 AI answers and 10 resume imports a month". */
export const allowanceSummary = (a: Allowances) =>
  `${n(a.evaluate)} job match evaluations, ${n(a.draft)} drafts, ${n(a.answer)} AI answers and ${n(a.resume_import)} resume imports a month`;

/** A plan's feature list, its credits line replaced by the API's allowances when it sends them. */
export const planFeatures = (plan: Plan, allowances?: Allowances) =>
  allowances ? plan.features.map((f) => (/AI credits a month$/.test(f) ? allowanceSummary(allowances) : f)) : plan.features;

// Display prices only, and the fallback when the API has no plan catalogue
// (GET /v1/billing/plans). The server charges its own configured price, so
// editing these never changes what anyone is charged.
export const PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Free',
    tagline: 'Everything that does not need AI, free forever, plus a small monthly AI allowance.',
    credits: 0,
    entitlements: [],
    features: [
      'Search every indexed job',
      'Filters for role, keywords, location and remote work',
      'Application pipeline and follow-up reminders',
      'Profile and one-click autofill in the extension',
      'Export your data any time',
    ],
    prices: [],
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'AI that reads every posting for you.',
    credits: 500,
    entitlements: ['ai_evaluate', 'ai_drafts', 'ai_resume_import'],
    features: [
      'Everything in Free',
      '500 AI credits a month',
      'Match score and fit summary for any job',
      'Alerts for new matches by daily email or push',
      'Cover letters, answers and outreach drafts',
      'Fill your profile from your resume',
    ],
    prices: [
      { amount: 299, currency: 'INR', interval: 'month' },
      { amount: 799, currency: 'INR', interval: 'quarter' },
      { amount: 9, currency: 'USD', interval: 'month' },
    ],
  },
];

export const planById = (id: PlanId) => PLANS.find((p) => p.id === id)!;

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

/** A plan the API sells, from GET /v1/billing/plans. */
export interface CataloguePlan { interval: BillingInterval; currency: Currency; amount: number }

/**
 * The Pro prices on sale in `currency`. With the API's catalogue, exactly what it lists, at its price.
 * Without one (an older API answers 404, which only sold monthly and yearly), monthly only.
 */
export function offeredPrices(catalogue: CataloguePlan[] | undefined, currency: Currency): PlanPrice[] {
  const listed = catalogue?.filter((p) => p.currency === currency) ?? [];
  if (listed.length) return listed;
  const monthly = priceFor(planById('pro'), currency, 'month');
  return monthly ? [monthly] : [];
}

/** "a month", "every 3 months". 'year' only for subscriptions from before it was retired. */
export const PER: Record<NonNullable<Subscription['interval']>, string> = { month: 'a month', quarter: 'every 3 months', year: 'a year' };

/** Percent saved by paying for 3 months at once instead of three monthly payments. */
export function quarterlySaving(prices: PlanPrice[]): number {
  const m = prices.find((p) => p.interval === 'month');
  const q = prices.find((p) => p.interval === 'quarter');
  return m && q ? Math.round((1 - q.amount / (m.amount * 3)) * 100) : 0;
}

/** Whole amounts print without decimals (₹299), anything else to the paise (₹352.82). */
export function formatPrice(p: PlanPrice): string {
  return new Intl.NumberFormat(p.currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency: p.currency, minimumFractionDigits: Number.isInteger(p.amount) ? 0 : 2, maximumFractionDigits: 2,
  }).format(p.amount);
}

/** INR prices are shown and stored excluding GST; 18% is added at checkout. */
export const GST_RATE = 0.18;
/** The GST on a base price, rounded to the paise. */
export const gstOn = (amount: number) => Math.round(amount * GST_RATE * 100) / 100;
/** A base price plus GST, rounded to the paise: 299 → 352.82, 799 → 942.82. */
export const withGst = (amount: number) => Math.round((amount + gstOn(amount)) * 100) / 100;
