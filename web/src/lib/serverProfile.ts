import { saas, type ServerProfile } from './saas/client';
import { profilePlace, readSearchDefaults, terms, writeSearchDefaults } from './jobQuery';
import type { CandidateProfile } from '../types/profile';
import { getStoredProfile, saveStoredProfile, SYNC_EVENT } from './profileStorage';

/**
 * The signed-in user's profile on the server (GET/PUT /v1/profile), which the server matches new
 * postings against and digests by email. This browser keeps its own copy (profile + search
 * defaults in localStorage); these two functions move it across.
 */
// The digest is opt-in: off until the user ticks it at sign-in or in their profile.
export const DIGEST_DEFAULTS = { min_score: 70, digest_enabled: false };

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
 * Server values win where they are set; an error leaves the local copy alone. A null profile (first
 * sign-in) is seeded from this browser when it has search defaults, so the digest has something to match.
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
  if ((profile.headline && profile.headline !== p.headline) || (profile.skills?.length && profile.skills.join() !== p.skills.join()) || Object.keys(fromServer).length) {
    saveStoredProfile({ ...p, ...fromServer, headline: profile.headline || p.headline, skills: profile.skills?.length ? profile.skills : p.skills });
  }
  window.dispatchEvent(new Event(SYNC_EVENT));
  return profile;
}

/** Sends the local profile and search defaults up, keeping server-only fields (country, digest, push) unless given. */
export async function pushServerProfile(extra: Partial<ServerProfile> = {}): Promise<ServerProfile> {
  // Always read first: PUT replaces the profile, and fields this browser does not hold (push_enabled) must survive it.
  const current = (await saas().getProfile().catch(() => ({ profile: null }))).profile;
  const p = getStoredProfile();
  const d = readSearchDefaults();
  const place = profilePlace(p, d);
  const body: ServerProfile & Extras = {
    ...DIGEST_DEFAULTS,
    ...current,
    headline: p.headline || undefined,
    skills: p.skills,
    target_roles: terms(d.roles),
    locations: terms(d.location).length ? terms(d.location) : place.cities,
    excludes: terms(d.excludes),
    ...(place.country ? { country: place.country } : {}),
    ...extrasOf(p),
    ...extra,
  };
  return (await saas().putProfile(body)).profile;
}

const DIGEST_OPT_IN = 'careeragent_digest_optin';

/** The sign-in page's digest checkbox, kept in localStorage so it survives the OAuth round trip. */
export function rememberDigestOptIn(on: boolean) {
  try {
    if (on) localStorage.setItem(DIGEST_OPT_IN, '1');
    else localStorage.removeItem(DIGEST_OPT_IN);
  } catch {
    /* storage blocked: the digest stays off, which is the safe default */
  }
}

/** Once per sign-in: fold the server profile into this browser, then switch the digest on if the user ticked it. */
export async function syncAfterSignIn() {
  await pullServerProfile();
  if (localStorage.getItem(DIGEST_OPT_IN) !== '1') return;
  try {
    await pushServerProfile({ digest_enabled: true });
    localStorage.removeItem(DIGEST_OPT_IN);
  } catch {
    /* kept for the next sign-in */
  }
}
