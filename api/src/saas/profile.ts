import type { FastifyInstance } from 'fastify';
import { pool } from '../db';
import { redis } from '../redis';
import { requireUser, SaasError } from './session';

/**
 * GET/PUT /v1/profile: the matching profile the background matcher
 * (src/saas/matching.ts) scores new jobs against, and the alert settings.
 */
export interface Profile {
  headline?: string;
  /** From the resume (POST /v1/ai/resume-import); part of what the profile embedding is made from (src/saas/embed.ts). */
  summary?: string;
  resume_text?: string;
  resumeText?: string;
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
  yoe_pref_min?: number;
  yoe_pref_max?: number;
  fresher?: boolean;
  grad_year?: number;
  /** The web's code ('INDIAN_CITIZEN', 'NEED_SPONSORSHIP', ...): what the extension's answers may say about it. */
  work_authorization?: string;
  /** Web push for new matches (src/saas/push.ts); off unless the user opts in. */
  push_enabled?: boolean;
  /** One Telegram message per new match for Pro users with Telegram linked (src/saas/telegram.ts); on unless false. */
  telegram_instant?: boolean;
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
  'total_yoe', 'relevant_yoe', 'yoe_pref_min', 'yoe_pref_max', 'fresher', 'grad_year', 'push_enabled', 'telegram_instant', 'digest_weekday', 'work_authorization',
  'resume_text',
] as const;

/**
 * The web sends its own names for these (career-agent-web src/lib/serverProfile.ts EXTRA_FIELDS); until this mapping
 * they were stripped as unknown keys, so the matcher and its prompt never saw years, notice or graduation year.
 */
const WEB_ALIASES = {
  notice_period_days: 'notice_days', total_experience_years: 'total_yoe', relevant_experience_years: 'relevant_yoe',
  is_fresher: 'fresher', graduation_year: 'grad_year', resumeText: 'resume_text',
  yoeRangeMin: 'yoe_pref_min', yoeRangeMax: 'yoe_pref_max',
} as const;
type WebAliases = { [K in keyof typeof WEB_ALIASES]?: unknown } & { current_ctc_fixed_lpa?: number; current_ctc_variable_lpa?: number };

export const DEFAULT_MIN_SCORE = 70;

const list = (maxItems: number) => ({ type: 'array', maxItems, items: { type: 'string', maxLength: 200 }, default: [] });

// Fastify's Ajv fills the defaults and strips unknown keys (removeAdditional).
const profileSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    headline: { type: 'string', maxLength: 300 },
    summary: { type: 'string', maxLength: 3000 },
    resume_text: { type: 'string', maxLength: 6000 },
    resumeText: { type: 'string', maxLength: 6000 },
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
    yoe_pref_min: { type: 'number', minimum: 0, maximum: 60 },
    yoe_pref_max: { type: 'number', minimum: 0, maximum: 60 },
    yoeRangeMin: { type: 'number', minimum: 0, maximum: 60 },
    yoeRangeMax: { type: 'number', minimum: 0, maximum: 60 },
    fresher: { type: 'boolean' },
    grad_year: { type: 'integer', minimum: 1950, maximum: 2100 },
    work_authorization: { type: 'string', maxLength: 40 },
    notice_period_days: { type: 'integer', minimum: 0, maximum: 365 },
    total_experience_years: { type: 'number', minimum: 0, maximum: 60 },
    relevant_experience_years: { type: 'number', minimum: 0, maximum: 60 },
    is_fresher: { type: 'boolean' },
    graduation_year: { type: ['string', 'integer'], maxLength: 10 }, // the web keeps it as text; parsed in normalizeProfile
    current_ctc_fixed_lpa: { type: 'number', minimum: 0, maximum: 1000 },
    current_ctc_variable_lpa: { type: 'number', minimum: 0, maximum: 1000 },
    push_enabled: { type: 'boolean' },
    telegram_instant: { type: 'boolean' },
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
export function normalizeProfile(input: Profile & WebAliases): Profile {
  const { current_ctc_fixed_lpa: fixed, current_ctc_variable_lpa: variable, ...rest } = input;
  const p = { ...rest } as Profile;
  const any = p as unknown as Record<string, unknown>;
  for (const [web, key] of Object.entries(WEB_ALIASES)) {
    if (any[key] === undefined && any[web] !== undefined) any[key] = any[web];
    delete any[web];
  }
  if (typeof any.grad_year === 'string') {
    const y = Number((any.grad_year as string).match(/(?:19|20)\d{2}/)?.[0]);
    p.grad_year = Number.isFinite(y) ? y : undefined;
  }
  if (p.current_ctc_lpa === undefined && (fixed !== undefined || variable !== undefined)) {
    p.current_ctc_lpa = Math.round(((fixed ?? 0) + (variable ?? 0)) * 100) / 100; // CTC: fixed plus variable
  }
  if (p.work_authorization !== undefined && !String(p.work_authorization).trim()) delete p.work_authorization;
  if (p.relevant_yoe !== undefined && p.total_yoe !== undefined && p.relevant_yoe > p.total_yoe) {
    throw new SaasError(400, 'invalid_input', 'Relevant experience cannot be more than total experience.');
  }
  if (p.yoe_pref_min !== undefined && p.yoe_pref_max !== undefined && p.yoe_pref_min > p.yoe_pref_max) {
    throw new SaasError(400, 'invalid_input', 'Minimum experience preference cannot be more than maximum.');
  }
  const headline = p.headline?.trim();
  const summary = p.summary?.trim();
  const resume = (p.resume_text ?? (p as any).resumeText)?.trim();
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
    ...Object.fromEntries(OPTIONAL.filter((k) => k !== 'resume_text' && p[k] !== undefined).map((k) => [k, p[k]])),
    ...(resume ? { resume_text: resume } : {}),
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
  await redis.incr(`cand:ver:${userId}`).catch(() => undefined);
  return p;
}

/**
 * POST /v1/ai/resume-import: keeps what the user set (excludes, threshold, and any years, notice, pay or roles already
 * there) and takes the headline, summary and skills from the resume. The resume's location seeds `locations`, and its
 * total years (worked out from the dated roles), graduation year, notice, CTC and role titles fill those fields, only
 * when there are none yet.
 */
export async function saveImportedProfile(
  userId: string,
  imported: {
    headline?: string; summary?: string; skills?: string[]; location?: string; totalExperienceYears?: number;
    graduationYear?: string; noticePeriodDays?: number; currentCtcLpa?: number; expectedCtcLpa?: number; targetRoles?: string[];
  }
): Promise<void> {
  if (!imported.headline && !imported.skills?.length) return;
  const current = (await getProfile(userId)) ?? {
    skills: [], target_roles: [], locations: [], excludes: [], min_score: DEFAULT_MIN_SCORE, digest_enabled: false,
  };
  const grad = Number(imported.graduationYear);
  const fill: Partial<Profile> = {
    total_yoe: imported.totalExperienceYears, grad_year: grad >= 1950 && grad <= 2100 ? grad : undefined,
    notice_days: imported.noticePeriodDays, current_ctc_lpa: imported.currentCtcLpa, expected_ctc_lpa: imported.expectedCtcLpa,
  };
  const unset = Object.fromEntries(Object.entries(fill).filter(([k, v]) => v !== undefined && current[k as keyof Profile] === undefined));
  await saveProfile(userId, {
    ...current,
    ...unset,
    ...(imported.headline ? { headline: imported.headline } : {}),
    ...(imported.summary ? { summary: imported.summary } : {}),
    ...(imported.skills?.length ? { skills: imported.skills } : {}),
    locations: current.locations.length || !imported.location ? current.locations : [imported.location],
    target_roles: current.target_roles.length || !imported.targetRoles?.length ? current.target_roles : imported.targetRoles,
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
