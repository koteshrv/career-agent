import { saas, type ServerProfile } from './saas/client';
import { readSearchDefaults, terms, writeSearchDefaults } from './jobQuery';
import { getStoredProfile, saveStoredProfile, SYNC_EVENT } from './profileStorage';

/**
 * The signed-in user's profile on the server (GET/PUT /v1/profile), which the server matches new
 * postings against and digests by email. This browser keeps its own copy (profile + search
 * defaults in localStorage); these two functions move it across.
 */
// The digest is opt-in: off until the user ticks it at sign-in or in their profile.
export const DIGEST_DEFAULTS = { min_score: 70, digest_enabled: false };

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
  if ((profile.headline && profile.headline !== p.headline) || (profile.skills?.length && profile.skills.join() !== p.skills.join())) {
    saveStoredProfile({ ...p, headline: profile.headline || p.headline, skills: profile.skills?.length ? profile.skills : p.skills });
  }
  window.dispatchEvent(new Event(SYNC_EVENT));
  return profile;
}

/** Sends the local profile and search defaults up, keeping server-only fields (country, digest) unless given. */
export async function pushServerProfile(extra: Partial<ServerProfile> = {}): Promise<ServerProfile> {
  const current = extra.min_score === undefined || extra.digest_enabled === undefined
    ? (await saas().getProfile().catch(() => ({ profile: null }))).profile
    : null;
  const p = getStoredProfile();
  const d = readSearchDefaults();
  const body: ServerProfile = {
    ...DIGEST_DEFAULTS,
    ...current,
    headline: p.headline || undefined,
    skills: p.skills,
    target_roles: terms(d.roles),
    locations: terms(d.location),
    excludes: terms(d.excludes),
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
