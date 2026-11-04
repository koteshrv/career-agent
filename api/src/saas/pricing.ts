import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { creditWeights, planCredits, type CreditKind } from './credits';

/**
 * The Pro pass price, decided here and nowhere else (checkout, GET /v1/pricing, GET /v1/billing/plans, receipts).
 * The first EARLY_JOINER_LIMIT (200) paid buyers pay EARLY_PRICE_PAISE (14900), everyone after LIST_PRICE_PAISE (19900).
 * A buyer counts once their payment is captured (a paid invoice of a one-time Pro pass: admin grants, referral credits
 * and trials never create one). A refunded invoice stops counting, so a refund reopens its spot.
 * An order keeps the amount it was created at (subscriptions.amount), so a buyer who saw the early price still gets it
 * when the cap fills before they pay. Concurrent checkouts at 199/200 may overshoot the cap by a few; honoured, not blocked.
 */
const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isInteger(n) && n > 0 ? n : fallback;
};
export const listPaise = () => num('LIST_PRICE_PAISE', 19900);
export const earlyPaise = () => num('EARLY_PRICE_PAISE', 14900);
export const earlyLimit = () => num('EARLY_JOINER_LIMIT', 200);
/** Days a pass lasts as the pricing page states it (billing.ts grants one calendar month). */
export const VALIDITY_DAYS = 30;

export async function earlyTaken(): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM invoices i JOIN subscriptions s ON s.id = i.subscription_id
     WHERE i.status = 'paid' AND s.once AND s.plan = 'basic' AND s.provider = 'razorpay'`
  );
  return rows[0].n;
}

/** What a new order costs right now. `rupees` is what the order is created at (the subscription row's amount). */
export async function currentPrice() {
  const taken = await earlyTaken();
  const early = taken < earlyLimit();
  const paise = early ? earlyPaise() : listPaise();
  return { paise, rupees: Math.round(paise / 100), early, taken };
}

const ACTIONS: { kind: CreditKind; key: string; label: string; description: string }[] = [
  { kind: 'evaluate', key: 'score', label: 'Match score', description: 'How well one job fits your profile, with a short summary.' },
  { kind: 'evaluate_bulk', key: 'score_bulk', label: 'Match scores, in bulk', description: 'Scores for 2 to 20 jobs in one request, a flat cost.' },
  { kind: 'draft', key: 'draft', label: 'Cover letter or cold email', description: 'A draft written from your profile for one job.' },
  { kind: 'tailor', key: 'tailor', label: 'Tailored resume', description: 'Your resume rewritten for one job, as a PDF.' },
  { kind: 'resume_import', key: 'resume_import', label: 'Profile from resume', description: 'Fills your profile from an uploaded resume.' },
  { kind: 'answer', key: 'answer', label: 'Extension answer', description: 'An answer to an application question in the extension.' },
];

export async function pricingPayload() {
  const { paise, early, taken } = await currentPrice();
  const limit = earlyLimit();
  const w = creditWeights();
  return {
    currency: 'INR' as const,
    list: listPaise() / 100,
    price: paise / 100,
    early: { active: early, limit, taken: Math.min(taken, limit), left: Math.max(0, limit - taken) },
    credits: planCredits('basic'),
    validity_days: VALIDITY_DAYS,
    per_action: ACTIONS.map(({ kind, key, label, description }) => ({ key, label, description, credits: w[kind] })),
  };
}

export async function pricingRoutes(app: FastifyInstance) {
  // Public. A 30 s cache keeps a busy pricing page off the database; checkout never reads it.
  app.get('/v1/pricing', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=30');
    return pricingPayload();
  });
}
