import { parseQuery } from './nlquery.ts';

export interface ProfileInput { role?: string; country?: string; cities?: string[]; workMode?: string }
export interface Rung { updates: Record<string, string | null>; note: string }

/**
 * "Apply my profile" (a button the user presses) as a ladder of filter sets, strictest first: title as search words, then
 * place, seniority and work mode as filters. Skills are never filters; the search ranks by them instead.
 */
export function profileLadder(p: ProfileInput): Rung[] {
  const parsed = p.role ? parseQuery(p.role) : null;
  const place: Record<string, string | null> = {
    country: p.country || null, anywhere: null, cities: p.cities?.length ? p.cities.slice(0, 4).join(',') : null,
  };
  const wm = p.workMode && p.workMode !== 'any' ? p.workMode : null;
  const role = parsed ? parsed.text || p.role! : null;
  const full = { q: role, seniority: parsed?.filters.seniority ?? null, workplace_type: wm, ...place };
  const rungs: Rung[] = [{ updates: full, note: '' }];
  if (full.seniority || wm) rungs.push({ updates: { ...full, seniority: null, workplace_type: null }, note: 'Seniority and work mode were relaxed to find matching roles.' });
  if (place.cities) rungs.push({ updates: { ...full, seniority: null, workplace_type: null, cities: null }, note: 'No roles in your cities, so showing your country.' });
  return rungs;
}
