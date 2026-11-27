import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { creditWeights, planCredits, type CreditKind } from './credits';
import type { PaidPlan } from './billing';

/**
 * Two one-time 30-day passes: Plus and Pro.
 * Decided here and nowhere else (checkout, GET /v1/pricing, GET /v1/billing/plans, receipts).
 *
 * Plus: list Rs 199, offer Rs 149, 200 AI credits, no instant alerts.
 * Pro: list Rs 299, offer Rs 249, 400 AI credits, instant alerts on new job matches.
 *
 * The price is time-limited: OFFER_ACTIVE (default true) determines whether the offer price applies.
 * When OFFER_ACTIVE is false, the list price applies.
 * An order keeps the amount it was created at (subscriptions.amount), so in-flight checkouts keep their price.
 */
const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n > 0 ? n : fallback;
};

export const isOfferActive = (): boolean => process.env.OFFER_ACTIVE !== 'false';

export const listPaise = (plan: PaidPlan = 'pro'): number => {
  if (plan === 'plus') return num('LIST_PRICE_PLUS_PAISE', 19900);
  return num('LIST_PRICE_PRO_PAISE', num('LIST_PRICE_PAISE', 29900));
};

export const offerPaise = (plan: PaidPlan = 'pro'): number => {
  if (plan === 'plus') return num('OFFER_PRICE_PLUS_PAISE', 14900);
  return num('OFFER_PRICE_PRO_PAISE', 24900);
};

// Legacy exports kept for backward compatibility with existing tests
export const earlyPaise = () => offerPaise('pro');
export const earlyLimit = () => num('EARLY_JOINER_LIMIT', 200);

/** Days a pass lasts as the pricing page states it (billing.ts grants one calendar month). */
export const VALIDITY_DAYS = 30;

export async function earlyTaken(): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM invoices i JOIN subscriptions s ON s.id = i.subscription_id
     WHERE i.status = 'paid' AND s.once AND s.provider = 'razorpay'`
  );
  return rows[0]?.n ?? 0;
}

/** What a new order costs right now. `rupees` is what the order is created at (the subscription row's amount). */
export async function currentPrice(plan: PaidPlan = 'pro') {
  const active = isOfferActive();
  const paise = active ? offerPaise(plan) : listPaise(plan);
  return { paise, rupees: Math.round(paise / 100), early: active, offer: { active }, taken: 0 };
}

const ACTIONS: { kind: CreditKind; key: string; label: string; description: string }[] = [
  { kind: 'evaluate', key: 'score', label: 'Match score', description: 'How well one job fits your profile, with a short summary.' },
  { kind: 'evaluate_bulk', key: 'score_bulk', label: 'Match scores, in bulk', description: 'Scores for 2 to 20 jobs in one request, a flat cost.' },
  { kind: 'draft', key: 'draft', label: 'Cover letter, cold email or referral request', description: 'A draft written from your profile for one job.' },
  { kind: 'tailor', key: 'tailor', label: 'Tailored resume', description: 'Your resume rewritten for one job, as a PDF, with free AI chat edits on that draft.' },
  { kind: 'resume_import', key: 'resume_import', label: 'Profile from resume', description: 'Fills your profile from an uploaded resume.' },
  { kind: 'answer', key: 'answer', label: 'Extension answer', description: 'An answer to an application question in the extension.' },
];

export interface PricingTier {
  id: 'plus' | 'pro';
  name: string;
  list: number;
  price: number;
  credits: number;
  instant_alerts: boolean;
  offer: { active: boolean };
}

export async function pricingPayload() {
  const offerActive = isOfferActive();
  const plusCurrent = await currentPrice('plus');
  const proCurrent = await currentPrice('pro');
  const w = creditWeights();

  const tiers: PricingTier[] = [
    {
      id: 'plus',
      name: 'Plus',
      list: listPaise('plus') / 100,
      price: plusCurrent.rupees,
      credits: planCredits('plus'),
      instant_alerts: false,
      offer: { active: offerActive },
    },
    {
      id: 'pro',
      name: 'Pro',
      list: listPaise('pro') / 100,
      price: proCurrent.rupees,
      credits: planCredits('pro'),
      instant_alerts: true,
      offer: { active: offerActive },
    },
  ];

  return {
    currency: 'INR' as const,
    tiers,
    validity_days: VALIDITY_DAYS,
    per_action: ACTIONS.map(({ kind, key, label, description }) => ({ key, label, description, credits: w[kind] })),
    // Existing fields describing Pro for older web builds:
    list: listPaise('pro') / 100,
    price: proCurrent.rupees,
    early: { active: offerActive, limit: 0, taken: 0, left: 0 },
    credits: planCredits('pro'),
  };
}

export async function pricingRoutes(app: FastifyInstance) {
  // Public. A 30 s cache keeps a busy pricing page off the database; checkout never reads it.
  app.get('/v1/pricing', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=30');
    return pricingPayload();
  });
}
