import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { requireUser, SaasError } from './session';

/**
 * GET/PUT /v1/profile: the matching profile the background matcher
 * (src/saas/matching.ts) scores new jobs against, and the alert settings.
 */
export interface Profile {
  headline?: string;
  /** From the resume (POST /v1/ai/resume-import); part of what the profile embedding is made from (src/saas/embed.ts). */
  summary?: string;
  skills: string[];
  target_roles: string[];
  locations: string[];
  excludes: string[];
  country?: string;
  min_score: number;
  /** The email digest (src/saas/digest.ts, Pro only); off unless the user opts in. */
  digest_enabled: boolean;
  /** Weekly digests go out on digest_weekday (0 = Sunday, UTC), Monday when unset. */
  digest_frequency?: 'daily' | 'weekly';
  digest_weekday?: number;
  // Optional, mostly for India: pay in lakhs per annum, notice period, where and how they want to work.
  current_ctc_lpa?: number;
  expected_ctc_lpa?: number;
  notice_days?: number;
  serving_notice?: boolean;
  last_working_day?: string; // YYYY-MM-DD
  preferred_cities?: string[];
  work_mode?: 'remote' | 'hybrid' | 'onsite';
  total_yoe?: number;
  relevant_yoe?: number;
  fresher?: boolean;
  grad_year?: number;
  /** Web push for new matches (src/saas/push.ts); off unless the user opts in. */
  push_enabled?: boolean;
  /** Where the user would work. Unset: the matcher uses `country` alone, as before. */
  open_to?: OpenTo;
}

export interface OpenTo {
  india: boolean;
  remote: 'none' | 'india' | 'apac' | 'worldwide';
  relocate_countries: string[]; // ISO 3166-1 alpha-2
}

const OPTIONAL = [
  'current_ctc_lpa', 'expected_ctc_lpa', 'notice_days', 'serving_notice', 'last_working_day', 'work_mode',
  'total_yoe', 'relevant_yoe', 'fresher', 'grad_year', 'push_enabled', 'digest_weekday',
] as const;

export const DEFAULT_MIN_SCORE = 70;

const list = (maxItems: number) => ({ type: 'array', maxItems, items: { type: 'string', maxLength: 200 }, default: [] });

// Fastify's Ajv fills the defaults and strips unknown keys (removeAdditional).
const profileSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headline: { type: 'string', maxLength: 300 },
    summary: { type: 'string', maxLength: 3000 },
    skills: list(100),
    target_roles: list(20),
    locations: list(20),
    excludes: list(30),
    country: { type: 'string', pattern: '^([A-Za-z]{2})?$' },
    min_score: { type: 'integer', minimum: 0, maximum: 100, default: DEFAULT_MIN_SCORE },
    digest_enabled: { type: 'boolean', default: false },
    digest_frequency: { type: 'string', enum: ['daily', 'weekly'], default: 'weekly' },
    digest_weekday: { type: 'integer', minimum: 0, maximum: 6 },
    current_ctc_lpa: { type: 'number', minimum: 0, maximum: 1000 },
    expected_ctc_lpa: { type: 'number', minimum: 0, maximum: 1000 },
    notice_days: { type: 'integer', minimum: 0, maximum: 365 },
    serving_notice: { type: 'boolean' },
    last_working_day: { type: 'string', format: 'date' },
    preferred_cities: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 100 } },
    work_mode: { type: 'string', enum: ['remote', 'hybrid', 'onsite'] },
    total_yoe: { type: 'number', minimum: 0, maximum: 60 },
    relevant_yoe: { type: 'number', minimum: 0, maximum: 60 },
    fresher: { type: 'boolean' },
    grad_year: { type: 'integer', minimum: 1950, maximum: 2100 },
    push_enabled: { type: 'boolean' },
    open_to: {
      type: 'object',
      additionalProperties: false,
      properties: {
        india: { type: 'boolean', default: true },
        remote: { type: 'string', enum: ['none', 'india', 'apac', 'worldwide'], default: 'india' },
        relocate_countries: { type: 'array', maxItems: 20, items: { type: 'string', pattern: '^[A-Za-z]{2}$' }, default: [] },
      },
    },
  },
};

const clean = (l: string[]) => [...new Set(l.map((s) => s.trim()).filter(Boolean))];

/** Trims and de-duplicates; empty headline/country/cities and unset optional fields are dropped rather than stored. */
export function normalizeProfile(p: Profile): Profile {
  if (p.relevant_yoe !== undefined && p.total_yoe !== undefined && p.relevant_yoe > p.total_yoe) {
    throw new SaasError(400, 'invalid_input', 'Relevant experience cannot be more than total experience.');
  }
  const headline = p.headline?.trim();
  const summary = p.summary?.trim();
  const country = p.country?.trim().toUpperCase();
  const cities = clean(p.preferred_cities ?? []);
  return {
    ...(headline ? { headline } : {}),
    ...(summary ? { summary } : {}),
    skills: clean(p.skills),
    target_roles: clean(p.target_roles),
    locations: clean(p.locations),
    excludes: clean(p.excludes),
    ...(country ? { country } : {}),
    min_score: p.min_score,
    digest_enabled: p.digest_enabled,
    digest_frequency: p.digest_frequency ?? 'weekly',
    ...Object.fromEntries(OPTIONAL.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])),
    ...(cities.length ? { preferred_cities: cities } : {}),
    ...(p.open_to
      ? { open_to: { ...p.open_to, relocate_countries: clean(p.open_to.relocate_countries.map((c) => c.toUpperCase())) } }
      : {}),
  };
}

export async function getProfile(userId: string): Promise<Profile | null> {
  const { rows } = await pool.query('SELECT profile FROM user_profiles WHERE user_id = $1', [userId]);
  return rows[0]?.profile ?? null;
}

export async function saveProfile(userId: string, profile: Profile): Promise<Profile> {
  const p = normalizeProfile(profile);
  await pool.query(
    `INSERT INTO user_profiles (user_id, profile) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET profile = EXCLUDED.profile, updated_at = now()`,
    [userId, p]
  );
  return p;
}

/**
 * POST /v1/ai/resume-import: keeps what the user set (roles, excludes,
 * threshold) and takes the headline, summary and skills from the resume. The resume's
 * location seeds `locations` only when there are none yet.
 */
export async function saveImportedProfile(
  userId: string, imported: { headline?: string; summary?: string; skills?: string[]; location?: string }
): Promise<void> {
  if (!imported.headline && !imported.skills?.length) return;
  const current = (await getProfile(userId)) ?? {
    skills: [], target_roles: [], locations: [], excludes: [], min_score: DEFAULT_MIN_SCORE, digest_enabled: false,
  };
  await saveProfile(userId, {
    ...current,
    ...(imported.headline ? { headline: imported.headline } : {}),
    ...(imported.summary ? { summary: imported.summary } : {}),
    ...(imported.skills?.length ? { skills: imported.skills } : {}),
    locations: current.locations.length || !imported.location ? current.locations : [imported.location],
  });
}

export async function profileRoutes(app: FastifyInstance) {
  app.get('/v1/profile', async (request, reply) => {
    const user = await requireUser(request);
    reply.header('Cache-Control', 'no-store');
    return { profile: await getProfile(user.id) };
  });

  app.put('/v1/profile', { bodyLimit: 64 * 1024, attachValidation: true, schema: { body: profileSchema } }, async (request) => {
    const user = await requireUser(request);
    if (request.validationError) throw new SaasError(400, 'invalid_input', 'The profile is not valid.');
    return { profile: await saveProfile(user.id, request.body as Profile) };
  });
}
