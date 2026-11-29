import { saas, type ServerProfile } from './saas/client';
import { profilePlace, terms } from './jobQuery';
import type { CandidateProfile } from '../types/profile';
import { getSearchDefaults as readSearchDefaults, getStoredProfile, saveStoredProfile, setSearchDefaults as writeSearchDefaults } from './profileStorage';

/**
 * The matching profile on the server (GET/PUT /v1/profile), which the server matches new postings against (For you,
 * push alerts). It is a summary of the full profile and search defaults (the account store, src/lib/profileStorage.ts);
 * these two functions keep the two in step.
 */
export const MATCH_DEFAULTS = { min_score: 70 };

/**
 * The job-search facts Indian forms ask for, as optional snake_case keys on the server profile. An API that does
 * not know them yet strips them (Fastify removeAdditional), so sending them is safe either way.
 */
const EXTRA_FIELDS = {
  current_ctc_fixed_lpa: 'currentCtcFixedLpa',
  current_ctc_variable_lpa: 'currentCtcVariableLpa',
  expected_ctc_lpa: 'expectedCtcLpa',
  notice_period_days: 'noticePeriodDays',
  serving_notice: 'servingNotice',
  last_working_day: 'lastWorkingDay',
  notice_buyout: 'noticeBuyout',
  current_city: 'currentCity',
  preferred_cities: 'preferredCities',
  work_mode: 'workMode',
  total_experience_years: 'totalExperienceYears',
  relevant_experience_years: 'relevantExperienceYears',
  yoe_pref_min: 'yoeRangeMin',
  yoe_pref_max: 'yoeRangeMax',
  is_fresher: 'isFresher',
  graduation_year: 'graduationYear',
  work_authorization: 'workAuthorization',
  open_to: 'openTo',
} as const satisfies Record<string, keyof CandidateProfile>;
type Extras = { -readonly [K in keyof typeof EXTRA_FIELDS]?: CandidateProfile[(typeof EXTRA_FIELDS)[K]] };

function extrasOf(p: CandidateProfile): Extras {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(EXTRA_FIELDS)) {
    const v = p[field];
    if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)) out[key] = v;
  }
  return out as Extras;
}

/**
 * Server values win where they are set; an error leaves the full profile alone. A null matching profile (first
 * sign-in) is seeded from the full one when it has search defaults, so matching has something to go on.
 */
export async function pullServerProfile(): Promise<ServerProfile | null> {
  let profile: ServerProfile | null;
  try {
    profile = (await saas().getProfile()).profile;
  } catch {
    return null;
  }
  if (!profile) {
    const d = readSearchDefaults();
    return d.roles || d.keywords ? pushServerProfile().catch(() => null) : null;
  }
  const d = readSearchDefaults();
  const list = (server: string[] | undefined, local: string) => (server?.length ? server.join(', ') : local);
  writeSearchDefaults({ ...d, roles: list(profile.target_roles, d.roles), excludes: list(profile.excludes, d.excludes), location: list(profile.locations, d.location) });
  const p = getStoredProfile();
  // Extra fields the server returns (an API that stores them) fill in what this browser has not set.
  const fromServer: Partial<CandidateProfile> = {};
  for (const [key, field] of Object.entries(EXTRA_FIELDS)) {
    const v = (profile as unknown as Record<string, unknown>)[key];
    const mine = p[field];
    if (v !== undefined && v !== null && (mine === undefined || mine === null || mine === '')) (fromServer as Record<string, unknown>)[field] = v;
  }
  if (profile.resume_text && !p.resumeText) fromServer.resumeText = profile.resume_text;
  if ((profile.headline && profile.headline !== p.headline) || (profile.skills?.length && profile.skills.join() !== p.skills.join()) || Object.keys(fromServer).length) {
    saveStoredProfile({ ...p, ...fromServer, headline: profile.headline || p.headline, skills: profile.skills?.length ? profile.skills : p.skills });
  }
  return profile;
}

/** Sends the local profile and search defaults up, keeping server-only fields (country, push, digest) unless given. */
export async function pushServerProfile(extra: Partial<ServerProfile> = {}): Promise<ServerProfile> {
  // Always read first: PUT replaces the profile, and fields this browser does not hold (push_enabled, the digest) must survive it.
  const current = (await saas().getProfile().catch(() => ({ profile: null }))).profile;
  const p = getStoredProfile();
  const d = readSearchDefaults();
  const place = profilePlace(p, d);
  const rawResume = extra.resume_text !== undefined ? extra.resume_text : (p.resumeText || current?.resume_text);
  const resume_text = rawResume?.trim() ? rawResume.trim().slice(0, 6000) : undefined;
  const body: ServerProfile & Extras = {
    ...MATCH_DEFAULTS,
    // Off unless the user turned it on (Settings › Notifications); the API's default is off too.
    digest_enabled: false,
    ...current,
    headline: p.headline || undefined,
    skills: p.skills,
    // Empty search-default roles never wipe the server's (a resume import fills them there).
    target_roles: terms(d.roles).length ? terms(d.roles) : (current?.target_roles ?? []),
    locations: terms(d.location).length ? terms(d.location) : place.cities,
    excludes: terms(d.excludes),
    ...(place.country ? { country: place.country } : {}),
    ...(resume_text ? { resume_text } : {}),
    ...extrasOf(p),
    ...extra,
    ...(resume_text ? { resume_text } : {}),
  };
  return (await saas().putProfile(body)).profile;
}
