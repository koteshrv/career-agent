import { companyKey, displayCompany } from '../companyName';

/**
 * Result-time duplicate collapse (pure). The same posting often arrives from several sources under spellings of the
 * company ('TJX', 'TJX (jobs.tjx.com)') with no shared group_id. Two rows with the same company key, title and location
 * (letters and digits only, case-folded) are one result: the freshest stays, in the place of the first.
 */
const fold = (s: string | null | undefined) => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

/** Trailing words that only say which arm or legal entity posted ('NTT DATA North America' = 'NTT DATA'). */
const ENTITY = /(?:\s+(?:north america|americas|usa|us|india|uk|inc|llc|ltd|limited|corp|corporation|plc|pvt|private|group))+$/;
const companyOf = (c?: string) => companyKey(displayCompany(c ?? '')).replace(ENTITY, '');

export const dedupeKey = (r: { company?: string; title?: string; location?: string | null }) =>
  `${companyOf(r.company)}|${fold(r.title)}|${fold((r.location ?? '').replace(/[,\s-]*\b(?:india|ind)\s*$/i, ''))}`;

/** `time(row)`: the posting time used to pick the freshest (default: keep the first). */
export function dedupeRows<T extends { company?: string; title?: string; location?: string | null }>(rows: T[], time: (r: T) => number = () => 0): T[] {
  const at = new Map<string, number>();
  const out: T[] = [];
  for (const r of rows) {
    const k = dedupeKey(r), i = at.get(k);
    if (i === undefined) { at.set(k, out.length); out.push(r); } else if (time(r) > time(out[i])) out[i] = r;
  }
  return out;
}
