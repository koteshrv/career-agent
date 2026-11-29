/** The few profile fields the first-run flow asks you to confirm, and how they land in the profile and search defaults. */
import type { CandidateProfile } from '../types/profile';

export interface OnboardingDraft { role: string; years: string; skills: string; cities: string; notice: string; ctc: string }

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const numOrNull = (s: string) => (s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : null);

/** Years (to the nearest half) from the earliest start date in the work history to now, when the dates can be read. */
export function yearsFromExperience(p: Pick<CandidateProfile, 'experiences'>, now = new Date()): number | null {
  const starts = p.experiences.map((e) => Date.parse(e.startDate)).filter((t) => !Number.isNaN(t));
  return starts.length ? Math.max(0, Math.round((now.getTime() - Math.min(...starts)) / 3.156e10 * 2) / 2) : null;
}

/** "Platform Engineer Hyderabad" -> "Platform Engineer": drops the profile's own place when the parser left it on the role. */
export function stripPlace(role: string, location?: string | null): string {
  let r = role.trim();
  for (const place of (location ?? '').split(/[,/]/).map((x) => x.trim()).filter(Boolean)) {
    const at = r.toLowerCase().lastIndexOf(place.toLowerCase());
    if (at > 0 && at + place.length === r.length && /[\s,|\-–]$/.test(r.slice(0, at))) r = r.slice(0, at).replace(/[\s,|\-–]+$/, '');
  }
  return r;
}

/** The one value for total years: what the user entered, else derived from the work history. */
export const totalYears = (p: Pick<CandidateProfile, 'totalExperienceYears' | 'experiences'>) => p.totalExperienceYears ?? yearsFromExperience(p);

export function draftFrom(p: CandidateProfile): OnboardingDraft {
  const years = totalYears(p);
  return {
    role: stripPlace(p.headline || p.experiences[0]?.role || '', p.currentCity || p.location),
    years: years == null ? '' : String(years),
    skills: p.skills.join(', '),
    cities: (p.preferredCities?.length ? p.preferredCities : list(p.currentCity || p.location || '').slice(0, 1)).join(', '),
    notice: p.noticePeriodDays == null ? '' : String(p.noticePeriodDays),
    ctc: p.expectedCtcLpa == null ? '' : String(p.expectedCtcLpa),
  };
}

export function applyDraft(p: CandidateProfile, d: OnboardingDraft): { profile: CandidateProfile; defaults: { roles: string; keywords: string; excludes: string; location: string } } {
  const years = numOrNull(d.years);
  const cities = list(d.cities);
  return {
    profile: {
      ...p,
      headline: d.role.trim(),
      skills: list(d.skills),
      totalExperienceYears: years,
      isFresher: years === 0 ? true : p.isFresher,
      preferredCities: cities,
      currentCity: p.currentCity || cities[0] || '',
      noticePeriodDays: numOrNull(d.notice),
      expectedCtcLpa: numOrNull(d.ctc),
    },
    defaults: { roles: d.role.trim(), keywords: list(d.skills).slice(0, 8).join(', '), excludes: '', location: cities.join(', ') },
  };
}

/** The title part of a resume headline: "Platform Engineer | Azure · Kubernetes" -> "Platform Engineer" (the rest is skills, not a role). */
export const headlineTitle = (h?: string) => (h ?? '').split(/\s+[|·•—–]\s+/)[0].trim();
