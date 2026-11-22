import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../db';
import { isValidUuid } from '../app';
import { checkRateLimit } from '../redis';
import { cleanReason, storeScores, type Evaluation } from './ai';
import { keyHash, openJson, sealJson } from './storage';
import { extensionBearer, requireUser, requireUserOrExtension, SaasError } from './session';

/**
 * Account sync: what the web app used to keep in the browser, in the account, so every device shows the same.
 *   GET/PUT /v1/profile/details              the full profile (contact, experience, education, search defaults, pins)
 *   GET /v1/pipeline, PUT/DELETE /v1/pipeline/:id
 *   GET /v1/scores                           every score the account holds: the match cron's and POST /v1/ai/evaluate's
 *   GET/PUT /v1/drafts                       generated drafts, newest DRAFTS_KEEP
 *   GET/PUT /v1/answers, DELETE /v1/answers/:key   saved application answers, newest ANSWERS_KEEP
 *   POST /v1/account/import                  a browser's copy, once: adds what the account lacks, never overwrites
 * Free text is encrypted (sealJson: AES-256-GCM, FILE_ENC_KEY, the row as associated data); statuses, dates and job
 * ids are plain columns. Every row goes with the account (ON DELETE CASCADE, migration 0027). The extension's bearer
 * works on every route, for its next version.
 */
const PIPELINE_MAX = 2000;
const DRAFTS_KEEP = 24;
const ANSWERS_KEEP = 200;
const SCORES_MAX = 5000;
const DETAILS_CHARS = 400_000;
const STATUSES = ['SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED'];
const ID_RE = /^[\w.:-]{1,64}$/;

const s = (maxLength: number) => ({ type: 'string', maxLength });
const strings = (maxItems: number, maxLength: number) => ({ type: 'array', maxItems, items: s(maxLength) });

// Fastify's Ajv strips unknown keys (removeAdditional), so only these reach the database.
const itemSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    id: s(64), status: { type: 'string', enum: STATUSES },
    company: s(300), title: s(300), location: s(300), url: s(2048), salary: s(128), notes: s(5000),
    contactName: s(300), contactEmail: s(300), atsProvider: s(32),
    appliedDate: s(40), followUpDate: s(40), followedUp: { type: 'boolean' }, updatedAt: s(40),
  },
};
const PRIVATE = ['company', 'title', 'location', 'url', 'salary', 'notes', 'contactName', 'contactEmail', 'atsProvider'] as const;

const draftSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'kind'],
  properties: {
    key: { type: 'string', minLength: 1, maxLength: 400 },
    kind: { type: 'string', enum: ['resume', 'cover_letter', 'cold_email', 'referral'] },
    jobId: s(64), company: s(300), title: s(300), text: s(200_000), changes: strings(20, 500), savedAt: s(40),
    // Only for a draft with nothing to render it again from (a resume typeset before the JSON drafts).
    pdf: { type: ['string', 'null'], maxLength: 1_000_000 },
  },
};

const answerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['question', 'answer'],
  properties: { question: { type: 'string', minLength: 1, maxLength: 300 }, answer: { type: 'string', minLength: 1, maxLength: 5000 }, updatedAt: s(40) },
};

const scoreSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'score', 'verdict'],
  properties: {
    id: s(64), score: { type: 'integer', minimum: 0, maximum: 100 }, verdict: { type: 'string', enum: ['PASS', 'MARGINAL', 'FAIL'] },
    reason: s(2000), matches: strings(8, 200), gaps: strings(8, 200), scoredAt: s(40),
  },
};

type Item = { id?: string; status: string; appliedDate?: string; followUpDate?: string; followedUp?: boolean; updatedAt?: string } & Partial<Record<(typeof PRIVATE)[number], string>>;
type Draft = { key: string; kind: string; jobId?: string; savedAt?: string; pdf?: string | null; [k: string]: unknown };
type Answer = { question: string; answer: string; updatedAt?: string };
type ScoreIn = Omit<Evaluation, 'reason' | 'matches' | 'gaps'> & { reason?: string; matches?: string[]; gaps?: string[]; scoredAt?: string };

const iso = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const invalid = (what: string) => new SaasError(400, 'invalid_input', `The ${what} is not valid.`);
/** The extension's rule (src/lib/answers.ts there): one key for "Why us?" and "why us". */
export const normalizeQuestion = (q: string) => q.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

async function writer(request: FastifyRequest) {
  const user = await requireUserOrExtension(request);
  if (!(await checkRateLimit(user.id, 600, 600, 'sync-write').catch(() => true))) {
    throw new SaasError(429, 'rate_limited', 'Too many changes in a short time. Please wait a few minutes and try again.', 600);
  }
  return user;
}

// ---------------------------------------------------------------- rows

const pipelineAad = (userId: string, id: string) => `pipeline:${userId}:${id}`;
const draftAad = (userId: string, hash: string) => `draft:${userId}:${hash}`;
const answerAad = (userId: string, hash: string) => `answer:${userId}:${hash}`;

function toItem(userId: string, r: any) {
  return {
    ...openJson<Record<string, string>>(r.data, pipelineAad(userId, r.id)),
    id: r.id,
    ...(r.job_id ? { jobId: r.job_id } : {}),
    status: r.status,
    appliedDate: (r.applied_at ?? r.created_at).toISOString(),
    ...(r.follow_up_at ? { followUpDate: r.follow_up_at.toISOString() } : {}),
    followedUp: r.followed_up,
    updatedAt: r.updated_at.toISOString(),
  };
}

/** One query per item. `onlyNew` (the import): an item the account already has is left as it is. */
export async function saveItems(userId: string, items: Item[], onlyNew: boolean, source: 'web' | 'extension' | 'import' = 'web'): Promise<number> {
  let saved = 0;
  // ponytail: one INSERT per item; batch it if imports of thousands get slow.
  for (const it of items) {
    const id = it.id!;
    const data = Object.fromEntries(PRIVATE.filter((k) => it[k] !== undefined && it[k] !== '').map((k) => [k, it[k]]));
    const { rowCount } = await pool.query(
      `INSERT INTO user_pipeline (user_id, id, job_id, status, applied_at, follow_up_at, followed_up, data, updated_at, source)
       SELECT $1, $2, (SELECT j.id FROM jobs j WHERE j.id = $3::uuid), $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now()), $11::text
       WHERE (SELECT COUNT(*) FROM user_pipeline WHERE user_id = $1) < $10
          OR EXISTS (SELECT 1 FROM user_pipeline WHERE user_id = $1 AND id = $2)
       ON CONFLICT (user_id, id) DO ${onlyNew ? 'NOTHING' : `UPDATE SET job_id = EXCLUDED.job_id, status = EXCLUDED.status,
         applied_at = EXCLUDED.applied_at, follow_up_at = EXCLUDED.follow_up_at, followed_up = EXCLUDED.followed_up,
         data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, source = COALESCE(user_pipeline.source, EXCLUDED.source)`}`,
      [
        userId, id, isValidUuid(id) ? id : null, it.status, iso(it.appliedDate), iso(it.followUpDate), it.followedUp === true,
        sealJson(data, pipelineAad(userId, id)), iso(it.updatedAt), PIPELINE_MAX, source,
      ]
    );
    if (!rowCount && !onlyNew) throw new SaasError(409, 'pipeline_limit', `Your pipeline can hold ${PIPELINE_MAX} postings. Delete some first.`);
    saved += rowCount ?? 0;
  }
  return saved;
}

async function saveDrafts(userId: string, drafts: Draft[], onlyNew: boolean): Promise<number> {
  let saved = 0;
  for (const { kind, savedAt, ...d } of drafts) {
    const hash = keyHash(`${userId}:${d.key}`);
    const jobId = typeof d.jobId === 'string' && isValidUuid(d.jobId) ? d.jobId : null;
    const { rowCount } = await pool.query(
      `INSERT INTO user_drafts (user_id, key_hash, kind, job_id, data, saved_at)
       VALUES ($1, $2, $3, (SELECT j.id FROM jobs j WHERE j.id = $4::uuid), $5, COALESCE($6::timestamptz, now()))
       ON CONFLICT (user_id, key_hash) DO ${onlyNew ? 'NOTHING' : 'UPDATE SET kind = EXCLUDED.kind, job_id = EXCLUDED.job_id, data = EXCLUDED.data, saved_at = EXCLUDED.saved_at'}`,
      [userId, hash, kind, jobId, sealJson(d, draftAad(userId, hash)), onlyNew ? iso(savedAt) : null]
    );
    saved += rowCount ?? 0;
  }
  await pool.query(
    `DELETE FROM user_drafts WHERE user_id = $1 AND key_hash NOT IN (
       SELECT key_hash FROM user_drafts WHERE user_id = $1 ORDER BY saved_at DESC LIMIT $2)`,
    [userId, DRAFTS_KEEP]
  );
  return saved;
}

async function saveAnswers(userId: string, answers: Answer[], onlyNew: boolean): Promise<number> {
  let saved = 0;
  for (const a of answers) {
    const key = normalizeQuestion(a.question);
    if (!key || !a.answer.trim()) continue;
    const hash = keyHash(`${userId}:${key}`);
    const { rowCount } = await pool.query(
      `INSERT INTO user_answers (user_id, key_hash, data, updated_at) VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()))
       ON CONFLICT (user_id, key_hash) DO ${onlyNew ? 'NOTHING' : 'UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at'}`,
      [userId, hash, sealJson({ key, question: a.question.trim(), answer: a.answer.trim() }, answerAad(userId, hash)), onlyNew ? iso(a.updatedAt) : null]
    );
    saved += rowCount ?? 0;
  }
  await pool.query(
    `DELETE FROM user_answers WHERE user_id = $1 AND key_hash NOT IN (
       SELECT key_hash FROM user_answers WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2)`,
    [userId, ANSWERS_KEEP]
  );
  return saved;
}

async function saveDetails(userId: string, details: object, onlyNew: boolean): Promise<boolean> {
  if (JSON.stringify(details).length > DETAILS_CHARS) throw new SaasError(413, 'too_large', 'The profile is too large.');
  const { rowCount } = await pool.query(
    `INSERT INTO user_profile_details (user_id, data) VALUES ($1, $2)
     ON CONFLICT (user_id) DO ${onlyNew ? 'NOTHING' : 'UPDATE SET data = EXCLUDED.data, updated_at = now()'}`,
    [userId, sealJson(details, `profile:${userId}`)]
  );
  return Boolean(rowCount);
}

// ---------------------------------------------------------------- reads

export async function getDetails(userId: string): Promise<{ details: object | null; updated_at: Date | null }> {
  const { rows } = await pool.query('SELECT data, updated_at FROM user_profile_details WHERE user_id = $1', [userId]);
  return rows[0] ? { details: openJson(rows[0].data, `profile:${userId}`), updated_at: rows[0].updated_at } : { details: null, updated_at: null };
}

export async function listPipeline(userId: string) {
  const { rows } = await pool.query('SELECT * FROM user_pipeline WHERE user_id = $1 ORDER BY applied_at DESC NULLS LAST, created_at DESC', [userId]);
  return rows.map((r) => toItem(userId, r));
}

/** Applications the extension created and the user moved past SAVED: this (UTC) month and all time. */
export async function extensionStats(userId: string): Promise<{ month: number; total: number }> {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE COALESCE(applied_at, created_at) >= date_trunc('month', now()))::int AS month
       FROM user_pipeline WHERE user_id = $1 AND source = 'extension' AND status <> 'SAVED'`, [userId]);
  return rows[0];
}

export async function listDrafts(userId: string) {
  const { rows } = await pool.query('SELECT key_hash, kind, data, saved_at FROM user_drafts WHERE user_id = $1 ORDER BY saved_at DESC', [userId]);
  return rows.map((r) => ({ ...openJson<object>(r.data, draftAad(userId, r.key_hash)), kind: r.kind, savedAt: r.saved_at.toISOString() }));
}

export async function listAnswers(userId: string) {
  const { rows } = await pool.query('SELECT key_hash, data, updated_at FROM user_answers WHERE user_id = $1 ORDER BY updated_at DESC', [userId]);
  return rows.map((r) => ({ ...openJson<object>(r.data, answerAad(userId, r.key_hash)), updatedAt: r.updated_at.toISOString() }));
}

const validItem = (it: Item) => {
  if (!it.id || !ID_RE.test(it.id)) throw invalid('pipeline entry id');
  return it;
};
const cleanScore = (r: ScoreIn): Evaluation & { scoredAt?: string } => ({
  ...r, reason: cleanReason(r.reason ?? ''), matches: r.matches ?? [], gaps: r.gaps ?? [],
});

// ---------------------------------------------------------------- routes

export async function syncRoutes(app: FastifyInstance) {
  app.get('/v1/profile/details', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    reply.header('Cache-Control', 'no-store');
    return getDetails(user.id);
  });

  app.put('/v1/profile/details', {
    bodyLimit: 1024 * 1024, attachValidation: true,
    schema: { body: { type: 'object', required: ['details'], properties: { details: { type: 'object' } } } },
  }, async (request) => {
    const user = await writer(request);
    if (request.validationError) throw invalid('profile');
    await saveDetails(user.id, (request.body as { details: object }).details, false);
    return getDetails(user.id);
  });

  app.get('/v1/pipeline', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    reply.header('Cache-Control', 'no-store');
    return { items: await listPipeline(user.id) };
  });

  app.get('/v1/pipeline/extension-stats', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    reply.header('Cache-Control', 'no-store');
    return extensionStats(user.id);
  });

  app.put('/v1/pipeline/:id', {
    bodyLimit: 64 * 1024, attachValidation: true,
    schema: { body: { type: 'object', required: ['item'], properties: { item: itemSchema } } },
  }, async (request) => {
    const user = await writer(request);
    if (request.validationError) throw invalid('pipeline entry');
    const { id } = request.params as { id: string };
    const item = validItem({ ...(request.body as { item: Item }).item, id });
    await saveItems(user.id, [item], false, extensionBearer(request) === undefined ? 'web' : 'extension');
    const { rows } = await pool.query('SELECT * FROM user_pipeline WHERE user_id = $1 AND id = $2', [user.id, id]);
    return { item: toItem(user.id, rows[0]) };
  });

  // Idempotent: deleting what is already gone is not an error (another device got there first).
  app.delete('/v1/pipeline/:id', async (request, reply) => {
    const user = await writer(request);
    const { id } = request.params as { id: string };
    await pool.query('DELETE FROM user_pipeline WHERE user_id = $1 AND id = $2', [user.id, id]);
    return reply.status(204).send();
  });

  app.get('/v1/scores', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    const { rows } = await pool.query(
      `SELECT job_id::text AS id, score, verdict, reason, matches, gaps, scored_at FROM user_job_scores
       WHERE user_id = $1 ORDER BY scored_at DESC LIMIT $2`,
      [user.id, SCORES_MAX]
    );
    reply.header('Cache-Control', 'no-store');
    return {
      scores: rows.map(({ scored_at, matches, gaps, ...r }) => ({ ...r, matches: matches ?? [], gaps: gaps ?? [], scoredAt: scored_at.toISOString() })),
    };
  });

  app.get('/v1/drafts', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    reply.header('Cache-Control', 'no-store');
    return { drafts: await listDrafts(user.id) };
  });

  app.put('/v1/drafts', {
    bodyLimit: 1536 * 1024, attachValidation: true,
    schema: { body: { type: 'object', required: ['draft'], properties: { draft: draftSchema } } },
  }, async (request) => {
    const user = await writer(request);
    if (request.validationError) throw invalid('draft');
    await saveDrafts(user.id, [(request.body as { draft: Draft }).draft], false);
    return { saved: true };
  });

  // One draft by its client key (the web's `kind:jobId`); 204 whether or not it existed.
  app.delete('/v1/drafts', {
    schema: { querystring: { type: 'object', required: ['key'], properties: { key: { type: 'string', minLength: 1, maxLength: 400 } } } },
  }, async (request, reply) => {
    const user = await writer(request);
    const { key } = request.query as { key: string };
    await pool.query('DELETE FROM user_drafts WHERE user_id = $1 AND key_hash = $2', [user.id, keyHash(`${user.id}:${key}`)]);
    return reply.status(204).send();
  });

  app.get('/v1/answers', async (request, reply) => {
    const user = await requireUserOrExtension(request);
    reply.header('Cache-Control', 'no-store');
    return { answers: await listAnswers(user.id) };
  });

  app.put('/v1/answers', { bodyLimit: 32 * 1024, attachValidation: true, schema: { body: answerSchema } }, async (request) => {
    const user = await writer(request);
    if (request.validationError) throw invalid('answer');
    const a = request.body as Answer;
    if (!normalizeQuestion(a.question)) throw invalid('question');
    await saveAnswers(user.id, [a], false);
    return { key: normalizeQuestion(a.question) };
  });

  app.delete('/v1/answers/:key', async (request, reply) => {
    const user = await writer(request);
    const { key } = request.params as { key: string };
    await pool.query('DELETE FROM user_answers WHERE user_id = $1 AND key_hash = $2', [user.id, keyHash(`${user.id}:${normalizeQuestion(key)}`)]);
    return reply.status(204).send();
  });

  // Everything stored for the account, as a download (the Account page's "Export my data").
  app.get('/v1/account/export', async (request, reply) => {
    const user = await requireUser(request);
    if (!(await checkRateLimit(user.id, 10, 3600, 'account-export').catch(() => true))) {
      throw new SaasError(429, 'rate_limited', 'Too many exports. Please try again in an hour.', 3600);
    }
    const [details, pipeline, drafts, answers, sc, profile] = await Promise.all([
      getDetails(user.id), listPipeline(user.id), listDrafts(user.id), listAnswers(user.id),
      pool.query('SELECT job_id::text AS id, score, verdict, reason, matches, gaps, scored_at FROM user_job_scores WHERE user_id = $1 ORDER BY scored_at DESC', [user.id]),
      pool.query('SELECT profile FROM user_profiles WHERE user_id = $1', [user.id]).then((r) => r.rows[0]?.profile ?? null).catch(() => null),
    ]);
    reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="careeragent-export.json"');
    return {
      exported_at: new Date().toISOString(), account: { email: user.email }, profile, profile_details: details, pipeline, drafts, answers,
      scores: sc.rows.map(({ scored_at, ...r }) => ({ ...r, scoredAt: scored_at.toISOString() })),
    };
  });

  // The one-time upload of what a browser held before the account did. The account wins: only what it lacks is added.
  app.post('/v1/account/import', {
    bodyLimit: 8 * 1024 * 1024, attachValidation: true,
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          details: { type: 'object' },
          pipeline: { type: 'array', maxItems: PIPELINE_MAX, items: itemSchema },
          scores: { type: 'array', maxItems: SCORES_MAX, items: scoreSchema },
          drafts: { type: 'array', maxItems: 100, items: draftSchema },
          answers: { type: 'array', maxItems: 1000, items: answerSchema },
        },
      },
    },
  }, async (request) => {
    const user = await requireUserOrExtension(request);
    if (request.validationError) throw invalid('upload');
    if (!(await checkRateLimit(user.id, 20, 3600, 'sync-import').catch(() => true))) {
      throw new SaasError(429, 'rate_limited', 'Too many uploads. Please try again in an hour.', 3600);
    }
    const b = request.body as { details?: object; pipeline?: Item[]; scores?: ScoreIn[]; drafts?: Draft[]; answers?: Answer[] };
    const newest = <T>(list: T[], at: (x: T) => string | undefined, n: number) =>
      [...list].sort((x, y) => (at(y) ?? '').localeCompare(at(x) ?? '')).slice(0, n);
    return {
      details: b.details ? await saveDetails(user.id, b.details, true) : false,
      pipeline: await saveItems(user.id, (b.pipeline ?? []).filter((it) => it.id && ID_RE.test(it.id)), true, 'import'),
      scores: (await storeScores(user.id, (b.scores ?? []).map(cleanScore), 'import')).length,
      drafts: await saveDrafts(user.id, newest(b.drafts ?? [], (d) => d.savedAt, DRAFTS_KEEP), true),
      answers: await saveAnswers(user.id, newest(b.answers ?? [], (a) => a.updatedAt, ANSWERS_KEEP), true),
    };
  });
}
