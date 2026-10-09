import type { BillingInterval, Currency, Feature, PlanId } from './types';

export interface PlanPrice { amount: number; currency: Currency; interval: BillingInterval }

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** Monthly AI credits included (one credit = one AI evaluation or draft). */
  credits: number;
  features: string[];
  entitlements: Feature[];
  prices: PlanPrice[];
}

// Display prices only. The server creates orders from its own price table, so
// editing these never changes what anyone is charged.
export const PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Free',
    tagline: 'Everything that does not need AI, free forever.',
    credits: 0,
    entitlements: [],
    features: [
      'Search every indexed job, refreshed hourly',
      'Filters, saved searches and job alerts',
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
    entitlements: ['ai_evaluate', 'ai_drafts', 'ai_resume_import', 'ai_tailor'],
    features: [
      'Everything in Free',
      '500 AI credits a month',
      'Match score and fit summary for any job',
      'Cover letters, answers and outreach drafts',
      'Resume tailored to each job',
      'Fill your profile from your resume',
    ],
    prices: [
      { amount: 299, currency: 'INR', interval: 'month' },
      { amount: 2_990, currency: 'INR', interval: 'year' },
      { amount: 9, currency: 'USD', interval: 'month' },
      { amount: 90, currency: 'USD', interval: 'year' },
    ],
  },
];

export const planById = (id: PlanId) => PLANS.find((p) => p.id === id)!;

export function priceFor(plan: Plan, currency: Currency, interval: BillingInterval): PlanPrice | undefined {
  return plan.prices.find((p) => p.currency === currency && p.interval === interval);
}

export function formatPrice(p: PlanPrice): string {
  return new Intl.NumberFormat(p.currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency: p.currency, maximumFractionDigits: 0,
  }).format(p.amount);
}

export const FEATURE_LABEL: Record<Feature, string> = {
  ai_evaluate: 'AI match scores',
  ai_drafts: 'AI drafts',
  ai_resume_import: 'Fill from resume with AI',
  ai_tailor: 'Tailored resumes',
};
