import { parseQuery } from './nlquery.ts';

export interface ProfileInput { role?: string; skills?: string[]; country?: string; cities?: string[]; workMode?: string }
export interface Rung { updates: Record<string, string | null>; note: string }

/**
 * "Apply my profile" as a ladder of filter sets, strictest first. Title, place and work mode are the hard filters; skills are
 * mapped to the index's canonical lower-case names (the API matches them exactly), limited to the few the index knows, and the
 * first rungs to be dropped when nothing matches. `vocab` is the skills facet (canonical names); without it every mapped skill is kept.
 */
export function profileLadder(p: ProfileInput, vocab?: Set<string>): Rung[] {
  const parsed = p.role ? parseQuery(p.role) : null;
  const skills = [...new Set((p.skills ?? []).flatMap((s) => parseQuery(s).filters.skills ?? []))].filter((s) => !vocab || vocab.has(s)).slice(0, 3);
  const place: Record<string, string | null> = {
    country: p.country || null, anywhere: null, cities: p.cities?.length ? p.cities.slice(0, 4).join(',') : null,
  };
  const wm = p.workMode && p.workMode !== 'any' ? p.workMode : null;
  const role = parsed ? parsed.text || p.role! : null;
  const full = { q: role, seniority: parsed?.filters.seniority ?? null, skills: skills.join(',') || null, workplace_type: wm, ...place };
  const rungs: Rung[] = [{ updates: full, note: '' }];
  if (skills.length) rungs.push({ updates: { ...full, skills: null }, note: 'Showing roles matching your title and location; skills are not used as filters.' });
  if (full.seniority || wm) rungs.push({ updates: { ...full, skills: null, seniority: null, workplace_type: null }, note: 'Seniority and work mode were relaxed to find matching roles.' });
  if (place.cities) rungs.push({ updates: { ...full, skills: null, seniority: null, workplace_type: null, cities: null }, note: 'No roles in your cities, so showing your country.' });
  return rungs;
}
