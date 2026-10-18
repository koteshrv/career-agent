import { createHash, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { pool } from '../db';
import { aiPaused, costUsd, DAY_START, embedDailyMax } from './caps';
import { geminiKeys } from './gemini-pool';
import type { Profile } from './profile';

/**
 * Stage 1 of matching (src/saas/matching.ts) needs an embedding per active job and per profile. POST
 * /v1/cron/embed makes the missing or stale ones with the Gemini embedding API, BATCH texts per call:
 *   - profiles first (one per user, re-made when its text changes; cheap and what every ranking needs),
 *   - then active jobs, newest first, until none are left or embedDailyMax() jobs were embedded today (UTC),
 *   - and drops the embeddings of jobs that are no longer active, so the HNSW index only holds live jobs.
 * Each call is logged in ai_requests as feature 'embed' with no user, so it counts toward AI_DAILY_BUDGET_USD,
 * and the run stops once that budget is spent (src/saas/caps.ts). Without pgvector the route does nothing.
 *
 * Env (read at call time): the first of GEMINI_API_KEYS (else GEMINI_API_KEY), GEMINI_EMBED_MODEL (default gemini-embedding-2), EMBED_DAILY_MAX.
 */
export const EMBED_DIMS = 768;
const BATCH = 100; // batchEmbedContents' per-call maximum
const PAGE = 1000;
const JD_CHARS = 1500;

export const embedModel = () => process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-2';

/** Whether this database has pgvector and the 0018 tables. */
export async function vectorReady(): Promise<boolean> {
  const { rows } = await pool.query(`SELECT to_regclass('profile_embeddings') IS NOT NULL AS ok`);
  return rows[0].ok;
}

/** pgvector's text form, for a `$n::vector` parameter. */
export const toVector = (v: number[]) => `[${v.join(',')}]`;

/**
 * One batchEmbedContents call. Tokens are estimated at 4 characters each: the embedding API reports no usage.
 * gemini-embedding-2 takes no task_type; the task goes in the text instead (see jobText and profileText).
 */
export async function embedTexts(texts: string[]): Promise<{ vectors: number[][]; model: string; tokens: number }> {
  const key = geminiKeys()[0];
  if (!key) throw new Error('GEMINI_API_KEY is not set');
  const model = embedModel();
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${model}`, content: { parts: [{ text }] }, outputDimensionality: EMBED_DIMS,
      })),
    }),
    signal: AbortSignal.timeout(60_000),
  });
  // Status only: the provider's body never reaches logs.
  if (!res.ok) throw new Error(`gemini embed responded ${res.status}`);
  const body: any = await res.json();
  const vectors: number[][] = (body?.embeddings ?? []).map((e: any) => e?.values);
  if (vectors.length !== texts.length || vectors.some((v) => !Array.isArray(v) || v.length !== EMBED_DIMS)) {
    throw new Error('gemini embed returned an unexpected shape');
  }
  return { vectors, model, tokens: Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4) };
}

async function logEmbed(model: string, tokens: number, status: string) {
  await pool.query(
    `INSERT INTO ai_requests (id, user_id, feature, model, credits, tokens_in, tokens_out, cost_usd, status)
     VALUES ($1, NULL, 'embed', $2, 0, $3, 0, $4, $5)`,
    [randomUUID(), model, tokens, status === 'ok' ? costUsd(model, tokens, 0) : null, status]
  ).catch(() => {});
}

/** embedTexts, logged; null when the call failed (logged too) or the global budget is spent. */
async function embedLogged(texts: string[], log: FastifyBaseLogger): Promise<number[][] | null> {
  if (await aiPaused(false, log)) return null;
  try {
    const out = await embedTexts(texts);
    await logEmbed(out.model, out.tokens, 'ok');
    return out.vectors;
  } catch (err) {
    await logEmbed(embedModel(), 0, 'upstream_error');
    log.warn({ err: (err as Error).message }, 'Embedding call failed');
    return null;
  }
}

/** The document side: the posting's title, then company, location and the start of its description. */
export const jobText = (j: { title: string; company: string; location: string | null; jd: string }) =>
  `title: ${j.title} | text: ${[j.company, j.location].filter(Boolean).join(', ')}\n${j.jd}`.trim();

/** The query side: what the user wants (roles, headline) and has (skills, summary). Empty when there is nothing. */
export function profileText(p: Profile): string {
  const parts = [
    p.target_roles?.length ? `Roles: ${p.target_roles.join(', ')}` : '',
    p.headline ? `Headline: ${p.headline}` : '',
    p.skills?.length ? `Skills: ${p.skills.join(', ')}` : '',
    p.summary ? `Summary: ${p.summary}` : '',
  ].filter(Boolean);
  return parts.length ? `task: search result | query: ${parts.join('\n')}` : '';
}

export const profileHash = (p: Profile) => createHash('sha256').update(`${embedModel()}\n${profileText(p)}`).digest('hex');

// What a job's embedding is made from, as SQL over `jobs j`. content_hash stands in for the description so the
// check never reads the description itself. ponytail: a cleaned_description that changes on its own is not re-embedded.
const EMBED_INPUT_HASH = `md5(concat_ws('|', j.title, j.company, j.location, j.content_hash))`;

async function embedProfiles(log: FastifyBaseLogger): Promise<number> {
  const model = embedModel();
  const { rows } = await pool.query(
    `SELECT p.user_id, p.profile, e.profile_hash FROM user_profiles p
     JOIN users u ON u.id = p.user_id
     LEFT JOIN profile_embeddings e ON e.user_id = p.user_id
     WHERE u.deleted_at IS NULL`
  );
  const stale = rows
    .map((r) => ({ userId: r.user_id as string, text: profileText(r.profile), hash: profileHash(r.profile), old: r.profile_hash }))
    .filter((r) => r.text && r.hash !== r.old);
  let done = 0;
  for (let i = 0; i < stale.length; i += BATCH) {
    const batch = stale.slice(i, i + BATCH);
    const vectors = await embedLogged(batch.map((r) => r.text), log);
    if (!vectors) break;
    await pool.query(
      `INSERT INTO profile_embeddings (user_id, model, embedding, profile_hash, created_at)
       SELECT r.user_id, $1, r.embedding::vector, r.hash, now()
       FROM unnest($2::uuid[], $3::text[], $4::text[]) AS r(user_id, embedding, hash)
       ON CONFLICT (user_id) DO UPDATE SET model = EXCLUDED.model, embedding = EXCLUDED.embedding,
         profile_hash = EXCLUDED.profile_hash, created_at = EXCLUDED.created_at`,
      [model, batch.map((r) => r.userId), vectors.map(toVector), batch.map((r) => r.hash)]
    );
    done += batch.length;
  }
  return done;
}

async function embedJobs(log: FastifyBaseLogger): Promise<number> {
  const model = embedModel();
  const { rows: today } = await pool.query(`SELECT COUNT(*)::int AS n FROM job_embeddings WHERE created_at >= ${DAY_START}`);
  let left = embedDailyMax() - today[0].n;
  let done = 0;
  while (left > 0) {
    // PAGE jobs per scan of the anti-join, embedded BATCH at a time.
    const { rows } = await pool.query(
      `SELECT j.id::text, j.title, j.company, j.location, ${EMBED_INPUT_HASH} AS hash,
              left(coalesce(j.cleaned_description, j.raw_description, ''), ${JD_CHARS}) AS jd
       FROM jobs j LEFT JOIN job_embeddings e ON e.job_id = j.id
       WHERE j.status = 'active' AND j.is_flagged = false
         AND (e.job_id IS NULL OR e.input_hash <> ${EMBED_INPUT_HASH} OR e.model <> $1)
       ORDER BY j.created_at DESC NULLS LAST LIMIT $2`,
      [model, Math.min(PAGE, left)]
    );
    if (!rows.length) break;
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH);
      const vectors = await embedLogged(batch.map(jobText), log);
      if (!vectors) return done;
      await pool.query(
        `INSERT INTO job_embeddings (job_id, model, dims, embedding, input_hash, created_at)
         SELECT r.job_id, $1, ${EMBED_DIMS}, r.embedding::vector, r.hash, now()
         FROM unnest($2::uuid[], $3::text[], $4::text[]) AS r(job_id, embedding, hash)
         ON CONFLICT (job_id) DO UPDATE SET model = EXCLUDED.model, dims = EXCLUDED.dims, embedding = EXCLUDED.embedding,
           input_hash = EXCLUDED.input_hash, created_at = EXCLUDED.created_at`,
        [model, batch.map((r) => r.id), vectors.map(toVector), batch.map((r) => r.hash)]
      );
      done += batch.length;
    }
    left -= rows.length;
  }
  return done;
}

export async function runEmbedding(log: FastifyBaseLogger) {
  if (!(await vectorReady())) return { vector: false, profiles: 0, jobs: 0, pruned: 0 };
  const profiles = await embedProfiles(log);
  const jobs = await embedJobs(log);
  const { rowCount } = await pool.query(
    `DELETE FROM job_embeddings e USING jobs j WHERE j.id = e.job_id AND (j.status <> 'active' OR j.is_flagged)`
  );
  if (profiles || jobs || rowCount) log.info({ profiles, jobs, pruned: rowCount }, 'Embedding run finished');
  return { vector: true, profiles, jobs, pruned: rowCount ?? 0 };
}
