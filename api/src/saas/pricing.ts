import type { FastifyInstance } from 'fastify';
import { CREDITS_PRO, creditWeights, type CreditKind } from './credits';

/**
 * ONE paid plan: Pro, a one-time 30-day pass. THE price list: change the number below and nowhere else (checkout,
 * GET /v1/pricing, GET /v1/billing/plans, the renewing-subscription amount check all read PASS). Credits are the one
 * constant in credits.ts (CREDITS_PRO). There is deliberately no env override: a stale env var must never change what
 * is charged. Plus (and the earlier 249/299 Pro) are no longer sold; their passes keep working until their period ends
 * (billing.ts getSubscription) and an order keeps the amount it was created at (subscriptions.amount).
 */
export const PASS = { plan: 'pro' as const, name: 'Pro', paise: 14900, days: 30 };

/** Days a pass lasts as the pricing page states it (billing.ts grants exactly this many days). */
export const VALIDITY_DAYS = PASS.days;

/** What a new order costs, in whole rupees (the subscription row's amount). */
export const passRupees = (): number => Math.round(PASS.paise / 100);

const ACTIONS: { kind: CreditKind; key: string; label: string; description: string }[] = [
  { kind: 'evaluate', key: 'score', label: 'Match score', description: 'How well one job fits your profile, with a short summary.' },
  { kind: 'evaluate_bulk', key: 'score_bulk', label: 'Match scores, in bulk', description: 'Scores for 2 to 20 jobs in one request, a flat cost.' },
  { kind: 'draft', key: 'draft', label: 'Cover letter, cold email or referral request', description: 'A draft written from your profile for one job.' },
  { kind: 'tailor', key: 'tailor', label: 'Tailored resume', description: 'Your resume rewritten for one job, as a PDF, with free AI chat edits on that draft.' },
  { kind: 'resume_import', key: 'resume_import', label: 'Profile from resume', description: 'Fills your profile from an uploaded resume.' },
  { kind: 'answer', key: 'answer', label: 'Extension answer', description: 'An answer to an application question in the extension.' },
];

export function pricingPayload() {
  const w = creditWeights();
  return {
    currency: 'INR' as const,
    // The one pass. Older web builds read price/credits straight off the body (and `early`/`list` when present).
    price: passRupees(),
    credits: CREDITS_PRO,
    instant_alerts: true,
    validity_days: VALIDITY_DAYS,
    per_action: ACTIONS.map(({ kind, key, label, description }) => ({ key, label, description, credits: w[kind] })),
  };
}

export async function pricingRoutes(app: FastifyInstance) {
  // Public. A 30 s cache keeps a busy pricing page cheap; checkout never reads it.
  app.get('/v1/pricing', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=30');
    return pricingPayload();
  });
}
