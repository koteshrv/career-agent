import { pool } from '../db';
import { companyKey } from '../companyName';
import { COMPANY_TIERS, type NlFilters } from './nlquery';

/** The company-type (tier) and industry values a request filters on; unknown values (gcc) are dropped. */
export function tierFilter(nlf: NlFilters): { tiers: string[]; industries: string[] } {
  const ct = nlf.company_type;
  const tiers = (Array.isArray(ct) ? ct : ct ? ct.split(',') : []).map((c) => c.trim().toLowerCase()).filter((c) => COMPANY_TIERS.has(c));
  return { tiers, industries: nlf.industry ?? [] };
}

// The search index has company_key, not tier/industry, so a filtered text search sends the matching companies' keys:
// a few thousand short strings, cached for 10 minutes. ponytail: send the keys; add tier/industry to the index documents if the lists outgrow a filter.
const cache = new Map<string, { at: number; keys: string[] }>();
export async function companyKeysFor(tiers: string[], industries: string[]): Promise<string[]> {
  const id = tiers.join(',') + '|' + industries.join(',');
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 600_000) return hit.keys;
  const { rows } = await pool.query(
    `SELECT company_key FROM company_tier WHERE (cardinality($1::text[]) = 0 OR tier = ANY($1)) AND (cardinality($2::text[]) = 0 OR industry = ANY($2))`,
    [tiers, industries]
  );
  const keys = [...new Set<string>(rows.map((r: { company_key: string }) => companyKey(r.company_key)))];
  cache.set(id, { at: Date.now(), keys });
  return keys;
}
