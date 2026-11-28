import { createHash, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { pool, bgPool } from '../db';
import { aiPaused, costUsd, DAY_START, embedBudgetExempt, embedDailyMax } from './caps';
import { redis } from '../redis';
import { redactPii } from './pii-redact';
import { geminiKeys, maskKey, redisKey, retiredKeys, retryAfterSeconds, secondsToPacificMidnight, slotId } from './gemini-pool';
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
 * Scope: only active, non-flagged jobs in EMBED_COUNTRIES (comma list of ISO codes, empty = all; a job with no country
 * counts when IN is listed and its location names an Indian place) are embedded, and embeddings of jobs that leave it
 * are removed. EMBED_BUDGET_EXEMPT=true skips the global budget stop and logs no cost (see caps.ts).
 *
 * Env (read at call time): GEMINI_API_KEYS (else GEMINI_API_KEY), all used round-robin; GEMINI_EMBED_MODEL (default
 * gemini-embedding-2), EMBED_DAILY_MAX; per-key pacing EMBED_TPM, EMBED_RPM, EMBED_RPD (see embedTexts).
 * EMBED_PROVIDER=ollama embeds on an Ollama server instead (see embedOllama): OLLAMA_URL, OLLAMA_EMBED_MODEL (default
 * nomic-embed-text), OLLAMA_TOKEN, OLLAMA_EMBED_BATCH (32), OLLAMA_EMBED_TIMEOUT_MS (60000); EMBED_FALLBACK=gemini retries a
 * failed Ollama call on Gemini.
 */
export const EMBED_DIMS = 768;
const BATCH = 100; // batchEmbedContents' per-call maximum
const PAGE = 1000;
const JD_CHARS = 500; // the start of a posting is mostly boilerplate; title, skills and seniority carry the meaning and keep the text short (speed)

/**
 * Self-host (SELFHOST=1): the user's optional embedding provider (src/selfhost/enrich.ts registers it; null = embeddings
 * off). Its `label` is what job_embeddings.model / profile_embeddings.model hold, so vectors of two models never meet:
 * runs re-embed rows of another label, profileHash changes with it, and enrich.ts deletes the other labels' rows.
 * Every vector has EMBED_DIMS entries (the embedder refuses a model that returns another size).
 */
export interface SelfhostEmbedder { label: string; embed(texts: string[], kind: 'document' | 'query'): Promise<number[][]> }
let selfhostEmbedder: SelfhostEmbedder | null = null;
export const setSelfhostEmbedder = (e: SelfhostEmbedder | null) => { selfhostEmbedder = e; };
const selfhostMode = () => process.env.SELFHOST === '1';

const useOllama = () => process.env.EMBED_PROVIDER === 'ollama';
export const embedModel = () => selfhostMode() && selfhostEmbedder ? selfhostEmbedder.label : useOllama()
  ? process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text'
  : process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-2';

/** Whether this database has pgvector and the 0018 tables. */
export async function vectorReady(): Promise<boolean> {
  const { rows } = await pool.query(`SELECT to_regclass('profile_embeddings') IS NOT NULL AS ok`);
  return rows[0].ok;
}

/** pgvector's text form, for a `$n::vector` parameter. */
export const toVector = (v: number[]) => `[${v.join(',')}]`;

const num = (name: string, d: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : d;
};

/** Every key is retired, out of its daily quota or at EMBED_RPD: the run stops and keeps what it stored. */
export class EmbedKeysExhausted extends Error {}

// Per key (slotId of key + model), per process. ponytail: request counts are in memory (a restart forgets them; only a
// real PerDay 429 is kept in Redis, through gemini-pool's marker) and one request is in flight at a time.
type KeyState = { reqs: { t: number; tokens: number }[]; dayN: number; dayEnds: number; cooldownUntil: number; exhaustedUntil: number };
const keyStates = new Map<string, KeyState>();
let nextKey = 0;
const stateOf = (id: string) => {
  let s = keyStates.get(id);
  if (!s) keyStates.set(id, (s = { reqs: [], dayN: 0, dayEnds: 0, cooldownUntil: 0, exhaustedUntil: 0 }));
  return s;
};

/** Tests: forget pacing, cooldowns and exhaustion. */
export function resetEmbedKeys() {
  keyStates.clear();
  nextKey = 0;
}

export interface EmbedDeps { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }
const MAX_FAILURES = 6;

/**
 * Ollama /api/embed: no key pool, pacing or Redis slots. nomic-embed-text wants a task prefix, which `kind` picks
 * (Gemini's texts carry their task already, see jobText and profileText). Every vector must have EMBED_DIMS entries.
 */
async function embedOllama(texts: string[], kind: 'document' | 'query', fetchImpl: typeof fetch) {
  const model = embedModel();
  const url = process.env.OLLAMA_URL?.replace(/\/+$/, '');
  if (!url) throw new Error('OLLAMA_URL is not set');
  const batch = num('OLLAMA_EMBED_BATCH', 32), timeout = num('OLLAMA_EMBED_TIMEOUT_MS', 60_000);
  const prefix = kind === 'query' ? 'search_query: ' : 'search_document: ';
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += batch) {
    const part = texts.slice(i, i + batch);
    const res = await fetchImpl(`${url}/api/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(process.env.OLLAMA_TOKEN ? { authorization: `Bearer ${process.env.OLLAMA_TOKEN}` } : {}) },
      body: JSON.stringify({ model, input: part.map((t) => prefix + t), truncate: true }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error(`ollama embed responded ${res.status}`);
    const out: unknown = ((await res.json()) as any)?.embeddings;
    if (!Array.isArray(out) || out.length !== part.length || out.some((v) => !Array.isArray(v) || v.length !== EMBED_DIMS)) {
      throw new Error('ollama embed returned an unexpected shape');
    }
    vectors.push(...(out as number[][]));
  }
  return { vectors, model, tokens: 0 };
}

/**
 * batchEmbedContents over the pool of GEMINI_API_KEYS (one per Google Cloud project: quotas are per project),
 * round-robin, one request in flight. Tokens are estimated at 4 characters each: the embedding API reports no usage.
 * Per key it stays under EMBED_TPM (default 28000 tokens/min), EMBED_RPM (90/min) and EMBED_RPD (950/day), against
 * Gemini's 30000 / 100 / 1000: a batch over the token ceiling is split into sub-batches, and a key at its ceiling is
 * skipped, or waited for when every key is. A 429/5xx cools the key down for Retry-After; a PerDay body exhausts it
 * until midnight Pacific; 401/403/400 API_KEY_INVALID retires it. After MAX_FAILURES failed requests it throws;
 * with no key left it throws EmbedKeysExhausted.
 * gemini-embedding-2 takes no task_type; the task goes in the text instead (see jobText and profileText).
 */
export async function embedTexts(
  texts: string[], log?: FastifyBaseLogger, deps: EmbedDeps = {}, kind: 'document' | 'query' = 'document'
): Promise<{ vectors: number[][]; model: string; tokens: number }> {
  if (useOllama()) {
    try {
      return await embedOllama(texts, kind, deps.fetchImpl ?? fetch);
    } catch (err) {
      if (process.env.EMBED_FALLBACK !== 'gemini') throw err;
      log?.warn({ err: (err as Error).message }, 'Ollama embedding failed, falling back to Gemini');
      return embedGemini(texts, log, deps, process.env.GEMINI_EMBED_MODEL || 'gemini-embedding-2');
    }
  }
  return embedGemini(texts, log, deps, embedModel());
}

async function embedGemini(
  texts: string[], log: FastifyBaseLogger | undefined, deps: EmbedDeps, model: string
): Promise<{ vectors: number[][]; model: string; tokens: number }> {
  const keys = geminiKeys();
  if (!keys.length) throw new Error('GEMINI_API_KEY is not set');
  const { fetchImpl = fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = Date.now } = deps;
  const TPM = num('EMBED_TPM', 28_000), RPM = num('EMBED_RPM', 90), RPD = num('EMBED_RPD', 950);
  const est = (t: string) => Math.ceil(t.length / 4);

  // Sub-batches of at most TPM estimated tokens (a lone text is always allowed), in order.
  const parts: string[][] = [];
  for (let cur = 0, i = 0; i < texts.length; i++) {
    const t = est(texts[i]);
    if (!parts.length || cur + t > TPM) { parts.push([]); cur = 0; }
    parts[parts.length - 1].push(texts[i]);
    cur += t;
  }

  const vectors: number[][] = [];
  let failures = 0, lastStatus = 0;
  for (const part of parts) {
    const tokens = Math.min(part.reduce((n, t) => n + est(t), 0), TPM);
    for (;;) {
      const ids = keys.map((k) => slotId(k, model));
      const shared = await redis.mget(...ids.map(redisKey)).catch(() => ids.map(() => null));
      const t0 = now();
      let pick = -1, wake = Infinity, dead = 0;
      for (let n = 0; n < keys.length; n++) {
        const i = (nextKey + n) % keys.length;
        const st = stateOf(ids[i]);
        if (t0 > st.dayEnds) { st.dayN = 0; st.dayEnds = t0 + secondsToPacificMidnight() * 1000; }
        st.reqs = st.reqs.filter((r) => r.t > t0 - 60_000);
        if (retiredKeys.has(keys[i]) || shared[i] || st.exhaustedUntil > t0 || st.dayN >= RPD) { dead++; continue; }
        const used = st.reqs.reduce((s, r) => s + r.tokens, 0);
        if (st.cooldownUntil <= t0 && st.reqs.length < RPM && used + tokens <= TPM) { pick = i; break; }
        // When this key frees up: its cooldown ends, or enough of the minute's requests have aged out.
        let at = st.cooldownUntil, over = used + tokens - TPM;
        for (let k = 0; k < st.reqs.length && (over > 0 || st.reqs.length - k >= RPM); k++) {
          over -= st.reqs[k].tokens;
          at = Math.max(at, st.reqs[k].t + 60_000);
        }
        wake = Math.min(wake, at);
      }
      if (dead === keys.length) throw new EmbedKeysExhausted('every Gemini embedding key is exhausted or retired');
      if (pick < 0) { await sleep(Math.min(Math.max(wake - t0, 50), 60_000)); continue; }

      nextKey = pick + 1;
      const key = keys[pick], st = stateOf(ids[pick]);
      st.reqs.push({ t: t0, tokens });
      st.dayN++;
      let res: Response | undefined, errBody = '';
      try {
        res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            requests: part.map((text) => ({
              model: `models/${model}`, content: { parts: [{ text: redactPii(text).text }] }, outputDimensionality: EMBED_DIMS,
            })),
          }),
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) errBody = await res.text().catch(() => '');
      } catch { /* network error or timeout: cool the key down like a 5xx */ }
      if (res?.ok) {
        const json: any = await res.json();
        const out: number[][] = (json?.embeddings ?? []).map((e: any) => e?.values);
        if (out.length !== part.length || out.some((v) => !Array.isArray(v) || v.length !== EMBED_DIMS)) {
          throw new Error('gemini embed returned an unexpected shape');
        }
        vectors.push(...out);
        break;
      }
      // Status only: the provider's body is read for its quota fields and never reaches logs.
      const status = res?.status ?? 0;
      lastStatus = status;
      if (status === 401 || status === 403 || (status === 400 && errBody.includes('API_KEY_INVALID'))) {
        if (!retiredKeys.has(key)) log?.error({ key: maskKey(key), status }, 'Gemini key rejected, retiring it');
        retiredKeys.add(key);
        continue; // not counted as a failure: the next key may be fine
      }
      if (status !== 0 && status !== 429 && status < 500) throw new Error(`gemini embed responded ${status}`);
      if (status === 429 && errBody.includes('PerDay')) {
        const s = secondsToPacificMidnight();
        st.exhaustedUntil = now() + s * 1000;
        log?.warn({ keyIndex: pick, key: maskKey(key), seconds: s }, 'Gemini embedding key out of daily quota');
        await redis.set(redisKey(ids[pick]), '1', 'EX', s).catch(() => {});
        continue; // the key is out for the day, not a failed request: the next key (or EmbedKeysExhausted) decides
      } else {
        const wait = res ? retryAfterSeconds(res, errBody) : 20;
        st.cooldownUntil = now() + wait * 1000;
        log?.warn({ keyIndex: pick, key: maskKey(key), status, wait }, 'Gemini embedding key cooling down');
      }
      if (++failures >= MAX_FAILURES) throw new Error(`gemini embed responded ${lastStatus || 'with a network error'}`);
    }
  }
  return { vectors, model, tokens: Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4) };
}

async function logEmbed(model: string, tokens: number, status: string, latencyMs?: number) {
  const free = useOllama() && model === embedModel(); // local model: no spend to account for
  await pool.query(
    `INSERT INTO ai_requests (id, user_id, feature, model, credits, tokens_in, tokens_out, cost_usd, status, latency_ms, credits_q)
     VALUES ($1, NULL, 'embed', $2, 0, $3, 0, $4, $5, $6, 0)`,
    [randomUUID(), model, tokens, free ? 0 : status === 'ok' && !embedBudgetExempt() ? costUsd(model, tokens, 0) : null, status, latencyMs ?? null]
  ).catch(() => {});
}

/** embedTexts, logged; null when the call failed (logged too) or the global budget is spent. */
async function embedLogged(texts: string[], log: FastifyBaseLogger, kind: 'document' | 'query' = 'document'): Promise<number[][] | null> {
  // Self-host: only the embedding provider the user turned on (Settings > Enrichment & embeddings), or EMBED_PROVIDER=ollama;
  // else none, and matching ranks without stage-1 vectors. It reports its own errors (enrich.ts progress).
  if (selfhostMode() && selfhostEmbedder) {
    const e = selfhostEmbedder;
    return e.embed(texts, kind).catch(() => null);
  }
  if (selfhostMode() && !useOllama()) return null;
  if (!useOllama() && !embedBudgetExempt() && (await aiPaused(false, log))) return null;
  try {
    const t0 = Date.now();
    const out = await embedTexts(texts, log, {}, kind);
    // The stored rows are labelled embedModel(): Gemini vectors from a fallback would sit in the wrong vector space.
    if (out.model !== embedModel()) {
      log.warn({ model: out.model }, 'Embedding came from the fallback model, not storing it');
      return null;
    }
    await logEmbed(out.model, out.tokens, 'ok', Date.now() - t0);
    return out.vectors;
  } catch (err) {
    if (err instanceof EmbedKeysExhausted) { // not an upstream failure: the caller stops and keeps what it stored
      log.warn('All Gemini embedding keys are exhausted for the day, stopping the run');
      return null;
    }
    await logEmbed(embedModel(), 0, 'upstream_error');
    log.warn({ err: (err as Error).message }, 'Embedding call failed');
    return null;
  }
}

/** The document side: the posting's title, then company, location and the start of its description. */
export const jobText = (j: { title: string; company: string; location: string | null; jd: string; skills?: string[] | null; seniority?: string | null; workplace?: string | null }) => {
  const facts = [j.seniority && `Level: ${j.seniority}`, j.workplace && `Workplace: ${j.workplace}`, j.skills?.length && `Skills: ${j.skills.slice(0, 15).join(', ')}`].filter(Boolean).join(' | ');
  return `title: ${j.title} | text: ${[j.company, j.location].filter(Boolean).join(', ')}${facts ? `\n${facts}` : ''}\n${j.jd}`.trim();
};

/** The query side: what the user wants (roles, headline) and has (skills, summary). Empty when there is nothing. */
export function profileText(p: Profile): string {
  const resume = (p.resume_text || p.resumeText || '').replace(/\s+/g, ' ').trim();
  const resumeExcerpt = resume ? `Resume: ${resume.slice(0, 2000)}` : '';
  const parts = [
    p.target_roles?.length ? `Roles: ${p.target_roles.join(', ')}` : '',
    p.headline ? `Headline: ${p.headline}` : '',
    p.skills?.length ? `Skills: ${p.skills.join(', ')}` : '',
    p.summary ? `Summary: ${p.summary}` : '',
    resumeExcerpt,
  ].filter(Boolean);
  return parts.length ? `task: search result | query: ${parts.join('\n')}` : '';
}

export const profileHash = (p: Profile) => createHash('sha256').update(`${embedModel()}\n${profileText(p)}`).digest('hex');

// What a job's embedding is made from, as SQL over `jobs j`. content_hash stands in for the description so the
// check never reads the description itself. ponytail: a cleaned_description that changes on its own is not re-embedded.
const EMBED_INPUT_HASH = `md5(concat_ws('|', j.title, j.company, j.location, j.content_hash))`;

/** Jobs in scope, as a condition on `jobs j`; `next` adds a parameter. 'true' when EMBED_COUNTRIES is empty. */
export async function countryScope(next: (v: unknown) => string): Promise<string> {
  const cs = (process.env.EMBED_COUNTRIES ?? '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (!cs.length) return 'true';
  const nullCountry = cs.includes('IN') ? ` OR (j.country_code IS NULL AND j.location ~* ${next((await import('../app.js')).INDIA_PLACE_SQL_RE)})` : '';
  return `COALESCE(j.country_code = ANY(${next(cs)}::text[])${nullCountry}, false)`;
}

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
    const vectors = await embedLogged(batch.map((r) => r.text), log, 'query');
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

/** One query on its own connection with a longer statement_timeout (EMBED_SCAN_TIMEOUT_MS, default 120 s) than the pool's 10 s:
 * the missing-embedding anti-join reads past every already-embedded row before the cursor. */
async function scanQuery(sql: string, params: unknown[]) {
  const c = await bgPool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL statement_timeout = ${Math.floor(num('EMBED_SCAN_TIMEOUT_MS', 120_000))}`);
    const res = await c.query(sql, params);
    await c.query('COMMIT');
    return res;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
export const embedCursorKey = (model: string) => `embed:cursor:${model}`;

async function embedJobs(log: FastifyBaseLogger): Promise<number> {
  const model = embedModel();
  const { rows: today } = await scanQuery(`SELECT COUNT(*)::int AS n FROM job_embeddings WHERE created_at >= ${DAY_START}`, []);
  let left = embedDailyMax() - today[0].n;
  let done = 0;
  // The keyset cursor survives between calls (Redis; a rejected command just restarts from the beginning), so a call resumes
  // where the last stopped instead of re-reading every embedded row; it resets once a scan finds nothing. A job changed
  // behind the cursor is picked up on the next pass.
  const ck = embedCursorKey(model);
  let cursor = await redis.get(ck).catch(() => null) ?? ZERO_UUID;
  if (!/^[0-9a-f-]{36}$/.test(cursor)) cursor = ZERO_UUID;
  while (left > 0) {
    // PAGE jobs per scan, embedded BATCH at a time. Keyset on the primary key: ordering the anti-join by created_at
    // sorted every matching row on each scan, past the pool's 10 s statement_timeout at 280k jobs.
    const params: unknown[] = [model, Math.min(PAGE, left), cursor];
    const scope = await countryScope((v) => `$${params.push(v)}`);
    const { rows } = await scanQuery(
      `SELECT j.id::text, j.title, j.company, j.location, ${EMBED_INPUT_HASH} AS hash,
              j.skills, j.structured_metadata->>'seniority' AS seniority, j.workplace_type AS workplace,
              left(coalesce(j.cleaned_description, j.raw_description, ''), ${JD_CHARS}) AS jd
       FROM jobs j LEFT JOIN job_embeddings e ON e.job_id = j.id
       WHERE j.id > $3 AND j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND ${scope}
         AND (e.job_id IS NULL OR e.input_hash <> ${EMBED_INPUT_HASH} OR e.model <> $1)
       ORDER BY j.id LIMIT $2`,
      params
    );
    if (!rows.length) { await redis.del(ck).catch(() => {}); break; }
    cursor = rows[rows.length - 1].id;
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH);
      const vectors = await embedLogged(batch.map(jobText), log);
      if (!vectors) return done;
      // 100 HNSW inserts into a large index take longer than the pool's 10 s statement_timeout when the disk is busy.
      const c = await bgPool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL statement_timeout = '120s'`);
        await c.query(
          `INSERT INTO job_embeddings (job_id, model, dims, embedding, input_hash, created_at)
           SELECT r.job_id, $1, ${EMBED_DIMS}, r.embedding::vector, r.hash, now()
           FROM unnest($2::uuid[], $3::text[], $4::text[]) AS r(job_id, embedding, hash)
           ON CONFLICT (job_id) DO UPDATE SET model = EXCLUDED.model, dims = EXCLUDED.dims, embedding = EXCLUDED.embedding,
             input_hash = EXCLUDED.input_hash, created_at = EXCLUDED.created_at`,
          [model, batch.map((r) => r.id), vectors.map(toVector), batch.map((r) => r.hash)]
        );
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
      done += batch.length;
    }
    await redis.set(ck, cursor, 'EX', 7 * 86400).catch(() => {});
    left -= rows.length;
  }
  return done;
}

export async function runEmbedding(log: FastifyBaseLogger) {
  if (!(await vectorReady())) return { vector: false, profiles: 0, jobs: 0, pruned: 0 };
  const profiles = await embedProfiles(log);
  const jobs = await embedJobs(log);
  const params: unknown[] = [];
  const scope = await countryScope((v) => `$${params.push(v)}`);
  const client = await bgPool.connect();
  let rowCount: number | null = 0;
  try { // Spans every embedding, so it needs more than the pool's 10 s statement_timeout.
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = '120s'`);
    ({ rowCount } = await client.query(
      `DELETE FROM job_embeddings e USING jobs j
       WHERE j.id = e.job_id AND (j.status <> 'active' OR j.is_flagged OR j.hidden_reason IS NOT NULL OR NOT ${scope})`,
      params
    ));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (profiles || jobs || rowCount) log.info({ profiles, jobs, pruned: rowCount }, 'Embedding run finished');
  return { vector: true, profiles, jobs, pruned: rowCount ?? 0 };
}
