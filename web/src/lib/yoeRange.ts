import type { CandidateProfile } from '../types/profile';
import { yearsFromExperience } from './onboarding.ts';

const r1 = (n: number) => Math.round(n * 10) / 10;

/** The years a user will consider: their own range from Profile, else total experience rounded up (4.3 counts as 5), minus and plus 1. */
export function yoeRange(p?: Pick<CandidateProfile, 'totalExperienceYears' | 'yoeRangeMin' | 'yoeRangeMax'> & Partial<Pick<CandidateProfile, 'experiences'>> | null): { min: number; max: number } | null {
  if (typeof p?.yoeRangeMin === 'number' || typeof p?.yoeRangeMax === 'number') {
    return { min: p.yoeRangeMin ?? 0, max: p.yoeRangeMax ?? 60 };
  }
  const n = p?.totalExperienceYears ?? (p?.experiences ? yearsFromExperience({ experiences: p.experiences }) : null);
  if (typeof n !== 'number' || n < 0) return null;
  const up = Math.ceil(n);
  return { min: r1(Math.max(0, up - 1)), max: r1(up + 1) };
}
