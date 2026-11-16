import { PRICES } from './caps';

/**
 * AI cost ESTIMATES for the admin reports. The prices are owner-editable (cost_settings key `model_prices`, edited in the
 * admin Costs > Settings tab, see costSettings.ts); caps.ts PRICES only SEEDS the defaults shown before anything is saved.
 * USD per 1M tokens. Thinking (thought) tokens are billed at thinking_per_m, or at the output rate when that is null.
 * A model with no price is null, never 0: a cost of 0 is only for models listed as free (Gemma).
 */
export const PRICING_NOTE =
  'ESTIMATE: tokens x the per-model prices set in Costs > Settings (USD per 1M tokens, thinking billed as output unless set). ' +
  'Not an invoice. cost_usd is null where a model has no price set.';

export interface ModelPrice { in_per_m: number | null; out_per_m: number | null; thinking_per_m: number | null; cached_in_per_m: number | null; currency: 'USD'; note: string | null }
export type PriceTable = Record<string, ModelPrice>;

export const PRICE_SOURCE = 'https://ai.google.dev/gemini-api/docs/pricing';
export const PRICE_CHECKED = '2026-11-15';

/** The defaults: caps.ts PRICES with their source and date in `note`. */
export function seedPrices(): PriceTable {
  const out: PriceTable = {};
  for (const [m, [i, o]] of Object.entries(PRICES)) {
    out[m] = {
      in_per_m: i, out_per_m: o, thinking_per_m: null, cached_in_per_m: null, currency: 'USD',
      note: i === 0 && o === 0 ? `free tier (no paid price), ${PRICE_SOURCE}, checked ${PRICE_CHECKED}` : `standard paid list price, text, ${PRICE_SOURCE}, checked ${PRICE_CHECKED}`,
    };
  }
  return out;
}
export const blankPrice = (): ModelPrice => ({ in_per_m: null, out_per_m: null, thinking_per_m: null, cached_in_per_m: null, currency: 'USD', note: null });

/** The price entry only when both in and out are set; otherwise null ("set price"). */
export function priceFor(prices: PriceTable, model: string | null | undefined): ModelPrice | null {
  const p = model ? prices[model] : undefined;
  return p && p.in_per_m !== null && p.out_per_m !== null ? p : null;
}

/** Estimated USD for these tokens; null when the model has no price and tokens were spent (no tokens: 0). */
export function estimateCost(prices: PriceTable, model: string | null | undefined, tin: number, tout: number, thought: number): number | null {
  const p = priceFor(prices, model);
  if (!p) return tin + tout + thought === 0 ? 0 : null;
  return (tin * p.in_per_m! + tout * p.out_per_m! + thought * (p.thinking_per_m ?? p.out_per_m!)) / 1e6;
}

const LABELS: Record<string, string> = {
  background_match: 'Job ranking (background)', ai_evaluate: 'Job evaluation', ai_tailor: 'Resume tailoring', ai_drafts: 'Drafts',
  ai_resume_import: 'Resume import', draft_answer: 'Answer drafting', autofill_map: 'Autofill mapping', embed: 'Embeddings',
};
/** Display name of an ai_requests.feature; unknown features show as they are. */
export const featureLabel = (feature: string | null | undefined): string | null => (feature ? LABELS[feature] ?? feature : null);

/** 'system' = our own jobs (no user, embeddings, enrichment); 'user' = a user's request (background ranking included). Same rule as SCOPE_SQL. */
export const scopeOf = (userId: string | null, feature: string): 'system' | 'user' =>
  userId === null || feature === 'embed' || feature.startsWith('enrich') ? 'system' : 'user';
export const SCOPE_SQL = `CASE WHEN r.user_id IS NULL OR r.feature = 'embed' OR r.feature LIKE 'enrich%' THEN 'system' ELSE 'user' END`;

export type CostClass = 'user_ops' | 'enrichment' | 'other_system';
/**
 * Cost-summary buckets. background_match (and any ranking) is our own ranking job even though it carries a user id: other_system.
 * enrichment, jd-facts, embeddings or no user: enrichment (the JD-pulling AI). Everything else with a user: user_ops.
 */
export function classifyAi(userId: string | null, feature: string): CostClass {
  if (feature === 'background_match' || feature.startsWith('rank')) return 'other_system';
  if (userId === null || feature === 'embed' || feature.startsWith('enrich') || /^jd[-_]facts/.test(feature)) return 'enrichment';
  return 'user_ops';
}
export const CLASS_SQL = `CASE WHEN r.feature = 'background_match' OR r.feature LIKE 'rank%' THEN 'other_system'
  WHEN r.user_id IS NULL OR r.feature = 'embed' OR r.feature LIKE 'enrich%' OR r.feature ~ '^jd[-_]facts' THEN 'enrichment' ELSE 'user_ops' END`;
