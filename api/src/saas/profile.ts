import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { requireUser, SaasError } from './session';

/**
 * GET/PUT /v1/profile: the matching profile the background matcher
 * (src/saas/matching.ts) scores new jobs against, and the digest settings.
 */
export interface Profile {
  headline?: string;
  skills: string[];
  target_roles: string[];
  locations: string[];
  excludes: string[];
  country?: string;
  min_score: number;
  digest_enabled: boolean;
}

export const DEFAULT_MIN_SCORE = 70;

const list = (maxItems: number) => ({ type: 'array', maxItems, items: { type: 'string', maxLength: 200 }, default: [] });

// Fastify's Ajv fills the defaults and strips unknown keys (removeAdditional).
const profileSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headline: { type: 'string', maxLength: 300 },
    skills: list(100),
    target_roles: list(20),
    locations: list(20),
    excludes: list(30),
    country: { type: 'string', pattern: '^([A-Za-z]{2})?$' },
    min_score: { type: 'integer', minimum: 0, maximum: 100, default: DEFAULT_MIN_SCORE },
    digest_enabled: { type: 'boolean', default: true },
  },
};

const clean = (l: string[]) => [...new Set(l.map((s) => s.trim()).filter(Boolean))];

/** Trims and de-duplicates; empty headline/country are dropped rather than stored. */
export function normalizeProfile(p: Profile): Profile {
  const headline = p.headline?.trim();
  const country = p.country?.trim().toUpperCase();
  return {
    ...(headline ? { headline } : {}),
    skills: clean(p.skills),
    target_roles: clean(p.target_roles),
    locations: clean(p.locations),
    excludes: clean(p.excludes),
    ...(country ? { country } : {}),
    min_score: p.min_score,
    digest_enabled: p.digest_enabled,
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
 * threshold) and takes the headline and skills from the resume. The resume's
 * location seeds `locations` only when there are none yet.
 */
export async function saveImportedProfile(
  userId: string, imported: { headline?: string; skills?: string[]; location?: string }
): Promise<void> {
  if (!imported.headline && !imported.skills?.length) return;
  const current = (await getProfile(userId)) ?? {
    skills: [], target_roles: [], locations: [], excludes: [], min_score: DEFAULT_MIN_SCORE, digest_enabled: true,
  };
  await saveProfile(userId, {
    ...current,
    ...(imported.headline ? { headline: imported.headline } : {}),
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
