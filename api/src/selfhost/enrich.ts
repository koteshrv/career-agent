import type { FastifyBaseLogger } from 'fastify';
import { pool } from '../db';
import { AiCallFailed, AiHttpError, AiNotConfigured, endpointOrigin, getProviderFromState, type AiResult } from '../ai';
import { EMBED_DIMS, embedModel, setSelfhostEmbedder, vectorReady, type SelfhostEmbedder } from '../saas/embed';
import { runEmbeddingLocked, withRunLock } from '../saas/matching';
import { redactPii } from '../saas/pii-redact';
import { LOCAL_USER } from './auth';
import { trimTrailingSlashes } from '../strings';
import { selfhost } from './env';
import { aiConfigHooks, getState, seal, setState, unseal } from './state';
import { refreshRankIfStale } from './rankFresh';

/**
 * Optional enrichment and embeddings of a self-host install (Settings > Enrichment & embeddings), both OFF by default.
 * Docs: docs/SELFHOST.md "Enrichment and embeddings", docs/AI_PROVIDERS.md.
 *
 * Enrichment: the hosted pipeline's v2 field extraction (seeder extractor/ai_extractor.py build_extraction_prompt +
 * normalize_metadata, contract seeder docs/ENRICHMENT_V2.md), one AI call per job through the configured AI provider
 * (src/ai: its AI_CONCURRENCY limiter and 429/5xx retries). Batch-wise in the background: claims `batch_size` jobs
 * without `structured_metadata.enriched_at` (newest first, within `scope`), stops at `daily_cap` jobs per UTC day,
 * backs off on a 429, pauses on a key/model error until the settings change. The result is merged into
 * structured_metadata with schema_version 2, so the crawler's re-listing keeps it (database/pg.py _META) and the jobs
 * trigger fills the promoted columns search and ranking read (job_category, skills, cities, seniority, yoe).
 * Resumes after a restart by itself: what is pending is read from the jobs table.
 *
 * Embeddings: src/saas/embed.ts runEmbedding (profiles + active jobs, batch-wise, prunes inactive) with the user's
 * provider registered as its SelfhostEmbedder. EMBED_DIMS (768) only, as hosted (gemini-embedding-2 at 768); the
 * label (model) is stored with every vector and rows of any other label are deleted before a run, so one index never
 * holds two models.
 *
 * State (selfhost_state): `enrich` {enabled, batch_size, daily_cap, scope}; `embed` {enabled, kind, base_url, model,
 * key_enc}, the key sealed like the AI key (AAD kind|origin, dropped when the endpoint changes without a new key).
 * Progress is in memory: one API process runs it, under advisory lock ENRICH_LOCK.
 */

export const ENRICH_LOCK = 727277; // matching.ts holds 727275 (match) and 727276 (embed)
const TICK_MS = 60_000;
const MAX_ATTEMPTS = 3;
const JD_CHARS = 10_000;
const BACKOFF_MS = [60_000, 120_000, 300_000, 900_000, 1_800_000];

// ---------------------------------------------------------------- config

export type EnrichScope = 'profile' | 'all';
export interface EnrichConfig { enabled: boolean; batch_size: number; daily_cap: number; scope: EnrichScope }
export const ENRICH_DEFAULTS: EnrichConfig = { enabled: false, batch_size: 20, daily_cap: 200, scope: 'profile' };

export type EmbedKind = 'same' | 'gemini' | 'openai_compat' | 'ollama';
const EMBED_KINDS: readonly EmbedKind[] = ['same', 'gemini', 'openai_compat', 'ollama'];
interface StoredEmbed { enabled: boolean; kind: EmbedKind; base_url: string | null; model: string; key_enc: string | null }
export const EMBED_DEFAULT_MODEL: Record<EmbedKind, string> = { same: '', gemini: 'gemini-embedding-2', openai_compat: 'text-embedding-3-small', ollama: 'nomic-embed-text' };
const EMBED_DEFAULT_URL: Partial<Record<EmbedKind, string>> = { ollama: 'http://host.docker.internal:11434' };
const embedAad = (kind: EmbedKind, base_url?: string | null) => `selfhost_state:embed:api_key:${kind}|${endpointOrigin(base_url)}`;

const bad = (msg: string) => new AiHttpError(400, 'invalid_input', msg);
const int = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return v === undefined || v === null || v === '' ? d : Number.isInteger(n) && n >= lo && n <= hi ? n : NaN;
};

export async function getEnrichConfig(): Promise<EnrichConfig> {
  return { ...ENRICH_DEFAULTS, ...((await getState<Partial<EnrichConfig>>('enrich')) ?? {}) };
}

async function storedEmbed(): Promise<StoredEmbed> {
  return (await getState<StoredEmbed>('embed')) ?? { enabled: false, kind: 'same', base_url: null, model: '', key_enc: null };
}
const embedKey = (s: StoredEmbed) => {
  try { return s.key_enc && selfhost ? unseal(s.key_enc, selfhost.secret, embedAad(s.kind, s.base_url)) : undefined; } catch { return undefined; }
};

export interface EnrichInput {
  enrich?: Partial<EnrichConfig>;
  embed?: { enabled?: boolean; kind?: EmbedKind; base_url?: string | null; model?: string | null; api_key?: string | null };
}

/** PUT /v1/selfhost/enrichment (cookie only). 400 invalid_input on a bad value. */
export async function saveEnrichment(input: EnrichInput, log?: FastifyBaseLogger): Promise<void> {
  if (input?.enrich) {
    const cur = await getEnrichConfig();
    const e = input.enrich;
    const next: EnrichConfig = {
      enabled: e.enabled === undefined ? cur.enabled : e.enabled === true,
      batch_size: int(e.batch_size, 1, 100, cur.batch_size),
      daily_cap: int(e.daily_cap, 1, 100_000, cur.daily_cap),
      scope: e.scope === undefined ? cur.scope : e.scope,
    };
    if (Number.isNaN(next.batch_size)) throw bad('Batch size must be a whole number from 1 to 100.');
    if (Number.isNaN(next.daily_cap)) throw bad('The daily limit must be a whole number from 1 to 100,000.');
    if (next.scope !== 'profile' && next.scope !== 'all') throw bad('Scope must be "profile" or "all".');
    await setState('enrich', next);
  }
  if (input?.embed) {
    const old = await storedEmbed();
    const e = input.embed;
    const kind = e.kind ?? old.kind;
    if (!EMBED_KINDS.includes(kind)) throw bad('Pick an embedding provider: same, gemini, openai_compat or ollama.');
    let base_url = kind === 'same' ? null : trimTrailingSlashes(String(e.base_url ?? (kind === old.kind ? old.base_url ?? '' : '')).trim()) || null;
    if (kind === 'openai_compat' && !base_url) throw bad('Enter the base URL of the embeddings server, ending in /v1.');
    if (base_url) {
      let u: URL;
      try { u = new URL(base_url); } catch { throw bad('The base URL is not a valid URL.'); }
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw bad('The base URL must start with http:// or https:// and carry no user name or password.');
      base_url = u.toString().replace(/\/+$/, '');
    }
    const model = String(e.model ?? (kind === old.kind ? old.model : '') ?? '').trim();
    if (model.length > 200) throw bad('That model name is too long.');
    // The key rule of saveAiConfig: kept only for the same kind and endpoint origin (security review M1).
    const sameEndpoint = old.kind === kind && endpointOrigin(old.base_url) === endpointOrigin(base_url);
    const api_key = kind === 'same' ? undefined : e.api_key === undefined || e.api_key === null
      ? (sameEndpoint ? embedKey(old) : undefined) : String(e.api_key).trim() || undefined;
    if (api_key && api_key.length > 500) throw bad('That API key is too long.');
    if (kind === 'gemini' && !api_key) throw bad('Enter the Gemini API key for embeddings.');
    if (!selfhost) throw new Error('self-host mode is off');
    await setState('embed', {
      enabled: e.enabled === undefined ? old.enabled : e.enabled === true, kind, base_url, model,
      key_enc: api_key ? seal(api_key, selfhost.secret, embedAad(kind, base_url)) : null,
    } satisfies StoredEmbed);
  }
  resumeEnrichment();
  await refreshEmbedder().catch(() => undefined);
  if (log) kickEnrichment(log);
}

/** GET view: never the key. */
export async function enrichmentView() {
  const [enrich, s] = await Promise.all([getEnrichConfig(), storedEmbed()]);
  return {
    enrich,
    embed: { enabled: s.enabled, kind: s.kind, base_url: s.base_url, model: s.model, has_key: !!embedKey(s), dims: EMBED_DIMS },
  };
}

// ---------------------------------------------------------------- embedder (768 dims only)

type Resolved = { kind: 'gemini' | 'openai_compat' | 'ollama'; base_url?: string; model: string; api_key?: string };

/** The embedding endpoint the settings mean; `same` borrows the AI provider's endpoint and key (only there). */
async function resolveEmbed(s: StoredEmbed): Promise<Resolved> {
  if (s.kind !== 'same') {
    return { kind: s.kind, base_url: s.base_url ?? EMBED_DEFAULT_URL[s.kind], model: s.model || EMBED_DEFAULT_MODEL[s.kind], api_key: embedKey(s) };
  }
  const ai = await aiConfigHooks.loadConfig();
  if (ai?.kind === 'gemini') return { kind: 'gemini', base_url: ai.base_url, model: s.model || 'gemini-embedding-2', api_key: ai.api_key };
  if (ai?.kind === 'openai_compat') {
    if (!s.model) throw new EmbedError('Enter the embedding model your AI server offers (for Ollama: nomic-embed-text).');
    return { kind: 'openai_compat', base_url: ai.base_url, model: s.model, api_key: ai.api_key };
  }
  throw new EmbedError(`Your AI provider (${ai?.kind ?? 'none'}) has no embeddings endpoint. Pick Gemini, Ollama or an OpenAI-compatible server for embeddings.`);
}

export class EmbedError extends Error {}

/** What job_embeddings.model holds: the hosted name for Gemini's model (same vectors as hosted), else kind:model. */
export const embedLabel = (r: Pick<Resolved, 'kind' | 'model'>) => (r.kind === 'gemini' ? r.model : `${r.kind}:${r.model}`);

async function postJson(url: string, headers: Record<string, string>, body: unknown, fetchImpl: typeof fetch) {
  let res: Response;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch { throw new EmbedError('Could not reach the embedding server. Check its address and that it is running.'); }
  const text = await res.text().catch(() => '');
  if (res.status === 429) throw new AiCallFailed('rate_limited', 'The embedding provider is limiting requests right now.');
  if (res.status === 401 || res.status === 403) throw new EmbedError('The embedding provider rejected the key.');
  if (res.status === 404) throw new EmbedError('The embedding provider does not know that model or address.');
  if (!res.ok) throw Object.assign(new EmbedError(`The embedding provider answered HTTP ${res.status}.`), { status: res.status, body: text });
  try { return JSON.parse(text); } catch { throw new EmbedError('The embedding provider answered with something that is not JSON.'); }
}

const checkDims = (vectors: unknown, n: number, model: string): number[][] => {
  if (!Array.isArray(vectors) || vectors.length !== n || vectors.some((v) => !Array.isArray(v) || v.some((x) => typeof x !== 'number'))) {
    throw new EmbedError('The embedding provider returned an unexpected answer.');
  }
  const bad = (vectors as number[][]).find((v) => v.length !== EMBED_DIMS);
  if (bad) throw new EmbedError(`"${model}" returns ${bad.length} numbers per vector; CareerAgent stores ${EMBED_DIMS} (as the hosted gemini-embedding-2). Use gemini-embedding-2, nomic-embed-text, or a model that accepts dimensions=${EMBED_DIMS}.`);
  return vectors as number[][];
};

/** One embed call per batch of texts (sub-batched per provider). `fetchImpl` is for tests. */
export function embedderFor(r: Resolved, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a)): SelfhostEmbedder {
  const label = embedLabel(r);
  const base = r.base_url?.replace(/\/+$/, '');
  const auth: Record<string, string> = r.api_key ? { authorization: `Bearer ${r.api_key}` } : {};
  const chunks = (texts: string[], n: number) => Array.from({ length: Math.ceil(texts.length / n) }, (_, i) => texts.slice(i * n, i * n + n));
  return {
    label,
    async embed(texts, kind) {
      const out: number[][] = [];
      if (r.kind === 'gemini') {
        // As the hosted embedGemini: batchEmbedContents at outputDimensionality 768, PII redacted, the task in the text.
        for (const part of chunks(texts, 100)) {
          const body = await postJson(`${base || 'https://generativelanguage.googleapis.com/v1beta'}/models/${encodeURIComponent(r.model)}:batchEmbedContents`,
            { 'x-goog-api-key': r.api_key ?? '' },
            { requests: part.map((t) => ({ model: `models/${r.model}`, content: { parts: [{ text: redactPii(t).text }] }, outputDimensionality: EMBED_DIMS })) }, fetchImpl);
          out.push(...checkDims(body?.embeddings?.map((e: any) => e?.values), part.length, r.model));
        }
      } else if (r.kind === 'ollama') {
        // As the hosted embedOllama: /api/embed with nomic's task prefixes.
        const prefix = kind === 'query' ? 'search_query: ' : 'search_document: ';
        for (const part of chunks(texts, 32)) {
          const body = await postJson(`${base}/api/embed`, auth, { model: r.model, input: part.map((t) => prefix + t), truncate: true }, fetchImpl);
          out.push(...checkDims(body?.embeddings, part.length, r.model));
        }
      } else {
        let dims = true; // ask for 768; a server that refuses the field gets the request without it (and its own size is checked)
        for (const part of chunks(texts, 100)) {
          let body: any;
          try {
            body = await postJson(`${base}/embeddings`, auth, { model: r.model, input: part, ...(dims ? { dimensions: EMBED_DIMS } : {}) }, fetchImpl);
          } catch (err) {
            if (!dims || (err as any).status !== 400 || !/dimension/i.test((err as any).body ?? '')) throw err;
            dims = false;
            body = await postJson(`${base}/embeddings`, auth, { model: r.model, input: part }, fetchImpl);
          }
          const data = Array.isArray(body?.data) ? [...body.data].sort((a, b) => (a?.index ?? 0) - (b?.index ?? 0)) : null;
          out.push(...checkDims(data?.map((d: any) => d?.embedding), part.length, r.model));
        }
      }
      return out;
    },
  };
}

let lastEmbedError: string | null = null;

/** Registers the configured embedder with embed.ts (null when off or not usable), so embedModel() and profileHash follow it. */
export async function refreshEmbedder(): Promise<SelfhostEmbedder | null> {
  const s = await storedEmbed();
  if (!s.enabled) { setSelfhostEmbedder(null); return null; }
  try {
    const inner = embedderFor(await resolveEmbed(s));
    const e: SelfhostEmbedder = {
      label: inner.label,
      embed: (texts, kind) => inner.embed(texts, kind).catch((err) => {
        lastEmbedError = err instanceof EmbedError || err instanceof AiCallFailed ? err.message : 'The embedding call failed.';
        if (err instanceof AiCallFailed && err.code === 'rate_limited') backoff('embed');
        throw err;
      }),
    };
    setSelfhostEmbedder(e);
    return e;
  } catch (err) {
    lastEmbedError = err instanceof EmbedError ? err.message : 'The embedding settings are not usable.';
    setSelfhostEmbedder(null);
    return null;
  }
}

/** POST /v1/selfhost/embeddings/test: embeds one line with the saved settings. Never throws. */
export async function testEmbeddings(fetchImpl?: typeof fetch): Promise<{ ok: boolean; ms: number; model?: string; dims?: number; error?: string }> {
  const t0 = Date.now();
  try {
    const r = await resolveEmbed(await storedEmbed());
    const e = embedderFor(r, fetchImpl);
    const [v] = await e.embed(['title: Software Engineer | text: test'], 'document');
    return { ok: true, ms: Date.now() - t0, model: e.label, dims: v.length };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: err instanceof EmbedError || err instanceof AiCallFailed ? err.message : 'The test call failed.' };
  }
}

// ---------------------------------------------------------------- enrichment prompt and normalizer (seeder ai_extractor.py v2)

export const SCHEMA_VERSION = 2;
const ENUMS: Record<string, string[]> = {
  job_category: 'software_engineering data_ai devops_cloud qa_testing security it_support_infra product design sales marketing customer_support operations finance hr legal consulting healthcare core_engineering other'.split(' '),
  seniority: 'intern entry junior mid senior staff principal lead manager director executive'.split(' '),
  role_type: ['individual_contributor', 'people_manager'],
  employment_type: ['full_time', 'part_time', 'contract', 'internship', 'temporary'],
  remote_policy: ['onsite', 'hybrid', 'remote'],
  salary_period: ['year', 'month', 'hour'],
  shift: ['day', 'night', 'rotational', 'us_hours', 'uk_hours'],
  degree_required: 'none diploma associates bachelors masters phd'.split(' '),
};
const INT_FIELDS = ['yoe_min', 'yoe_max', 'notice_period_days'];
const NUM_FIELDS = ['salary_min', 'salary_max', 'travel_percentage'];
const BOOL_FIELDS = ['is_expired', 'visa_sponsorship', 'has_equity', 'clearance_required'];
const LIST_FIELDS: Record<string, [number, number]> = { tech_stack: [20, 60], required_skills: [15, 80], cities: [10, 60], degree_fields: [8, 80], certifications_required: [10, 100], benefits: [12, 100] };
const STR_FIELDS: Record<string, number> = { core_title: 100, requirements_summary: 300 };

const RULES = `Rules: null/[] is correct when the posting does not say it; a guess is worse than null.
- yoe_min/yoe_max: only from an explicit years-of-experience statement, copying its numbers ("3+ years" = 3/null). Never infer from title or seniority.
- salary_*: only an explicit pay figure, else salary_*, currency, salary_period all null. Never guess a currency from company or country. Rupees/INR/Rs/LPA/lakh/crore = INR.
- benefits/has_equity: only what the posting lists.
- Enum fields take exactly one listed value, else null.`;
const SPEC = `Keys (all required):
is_expired bool: true only if the text says the job is closed/filled/expired (not for errors, access denied or scraper blocks)
core_title: role name only, no level/team/location/req code ("Senior SDE II - Payments (Bangalore)" = "Software Engineer")
job_category: ${ENUMS.job_category.join('|')}
seniority: ${ENUMS.seniority.join('|')}
role_type: individual_contributor|people_manager
yoe_min, yoe_max: int|null
tech_stack: [languages, frameworks, tools, platforms] max 20
required_skills: [non-tool skills] max 15
employment_type: ${ENUMS.employment_type.join('|')}
remote_policy: onsite|hybrid|remote
cities: [canonical names: Bengaluru, Gurugram, Mumbai, Chennai]
location_country: ISO-2
salary_min, salary_max: number as stated; currency: ISO-4217; salary_period: year|month|hour
notice_period_days: int ("immediate joiners" = 0)
shift: ${ENUMS.shift.join('|')}
degree_required: ${ENUMS.degree_required.join('|')}
degree_fields: ["B.E./B.Tech in CS/IT" = ["Computer Science","Information Technology"]]
certifications_required, benefits: [string]
travel_percentage: number; visa_sponsorship, has_equity, clearance_required: bool
requirements_summary: 1-2 factual sentences, max 300 chars, plain text`;
const EXAMPLE = '{"is_expired":false,"core_title":"Software Engineer","job_category":"software_engineering","seniority":"mid","role_type":"individual_contributor","yoe_min":3,"yoe_max":null,"tech_stack":["Python"],"required_skills":["API Design"],"employment_type":"full_time","remote_policy":"hybrid","cities":["Bengaluru"],"location_country":"IN","salary_min":null,"salary_max":null,"currency":null,"salary_period":null,"notice_period_days":null,"shift":null,"degree_required":"bachelors","degree_fields":["Computer Science"],"certifications_required":[],"benefits":[],"travel_percentage":null,"visa_sponsorship":null,"has_equity":null,"clearance_required":null,"requirements_summary":"3+ years of Python; B.Tech in CS."}';

/** The seeder's build_extraction_prompt (one posting). The description is untrusted text and goes last, as data. */
export const extractionPrompt = (company: string, title: string, description: string) =>
  `Extract job facts as ONE JSON object only (start with '{', no prose, no code fences). Never rewrite or reproduce the description.
${SPEC}
${RULES}
Example: ${EXAMPLE}

Company: ${company}
Title: ${title}
Description:
${description.slice(0, JD_CHARS)}

JSON:`;

const squash = (v: string) => v.replace(/\u0000/g, '').split(/\s+/).filter(Boolean).join(' ');
const str = (v: unknown, max: number) => (typeof v === 'string' ? squash(v).slice(0, max).trimEnd() || null : null);
const intOf = (v: unknown): number | null => {
  if (typeof v === 'boolean' || v === null || v === undefined) return null;
  const f = Number(v);
  return Number.isFinite(f) && f >= 0 && Math.abs(f) < 1e12 ? Math.trunc(f) : null;
};
const numOf = (v: unknown): number | null => {
  if (intOf(v) === null) return null;
  const f = Number(v);
  return f === Math.trunc(f) ? f : Math.round(f * 100) / 100;
};
const boolOf = (v: unknown) => (typeof v === 'boolean' ? v : typeof v === 'string' ? ({ true: true, false: false } as Record<string, boolean>)[v.trim().toLowerCase()] ?? null : null);
const enumOf = (v: unknown, allowed: string[]) => {
  const k = typeof v === 'string' ? v.toLowerCase().replace(/[\s_-]+/g, '') : null;
  return allowed.find((a) => a.replace(/_/g, '') === k) ?? null;
};
const listOf = (v: unknown, [n, max]: [number, number]) => {
  const out: string[] = [], seen = new Set<string>();
  for (const x of Array.isArray(v) ? v : typeof v === 'string' ? [v] : []) {
    const s = typeof x === 'string' ? str(x, max) : typeof x === 'number' ? String(x) : null;
    if (s && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); out.push(s); }
  }
  return out.slice(0, n);
};

/** The seeder's normalize_metadata: untrusted model output -> v2 keys with valid types; {} for an answer with none. */
export function normalizeMetadata(raw: unknown, model: string, now = new Date()): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const m: Record<string, unknown> = {};
  for (const [k, allowed] of Object.entries(ENUMS)) m[k] = enumOf(r[k], allowed);
  for (const k of INT_FIELDS) m[k] = intOf(r[k]);
  for (const k of NUM_FIELDS) m[k] = numOf(r[k]);
  for (const k of BOOL_FIELDS) m[k] = boolOf(r[k]);
  m.is_expired = m.is_expired === true;
  for (const [k, cap] of Object.entries(LIST_FIELDS)) m[k] = listOf(r[k], cap);
  for (const [k, max] of Object.entries(STR_FIELDS)) m[k] = str(r[k], max);
  const cc = r.location_country, cur = r.currency;
  m.location_country = typeof cc === 'string' && /^[A-Za-z]{2}$/.test(cc.trim()) ? cc.trim().toUpperCase() : null;
  m.currency = typeof cur === 'string' && /^[A-Za-z]{3}$/.test(cur.trim()) ? cur.trim().toUpperCase() : null;
  const given = (v: unknown) => !(v === null || v === undefined || v === '' || v === false || (Array.isArray(v) && !v.length)
    || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length));
  if (!Object.keys(m).some((k) => given(r[k]))) return {}; // a truncated answer such as {"batch_id": 0}
  return { ...m, schema_version: SCHEMA_VERSION, enriched_at: now.toISOString(), enrich_model: model.slice(0, 200) };
}

// ---------------------------------------------------------------- which jobs

const todayIso = () => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z').toISOString();

/** The jobs enrichment may take, as a condition on `jobs j` ('false' when the scope is the profile and it names no role). */
async function scopeSql(scope: EnrichScope, next: (v: unknown) => string): Promise<{ sql: string; needsRoles: boolean }> {
  const base = `j.status = 'active' AND j.is_flagged = false AND j.structured_metadata->>'enriched_at' IS NULL
    AND COALESCE((j.structured_metadata->>'enrich_attempts')::int, 0) < ${MAX_ATTEMPTS}`;
  if (scope === 'all') return { sql: base, needsRoles: false };
  const { rows } = await pool.query('SELECT profile FROM user_profiles WHERE user_id = $1', [LOCAL_USER.id]);
  const roles: string[] = (rows[0]?.profile?.target_roles ?? []).filter((r: unknown) => typeof r === 'string' && r.trim()).slice(0, 20);
  if (!roles.length) return { sql: 'false', needsRoles: true };
  const pats = roles.map((r) => `%${r.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  return { sql: `${base} AND j.title ILIKE ANY(${next(pats)}::text[])`, needsRoles: false };
}

export async function enrichCounts() {
  const cfg = await getEnrichConfig();
  const p: unknown[] = [];
  const scope = await scopeSql(cfg.scope, (v) => `$${p.push(v)}`);
  const [pending, today] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS n FROM jobs j WHERE ${scope.sql}`, p),
    pool.query(`SELECT COUNT(*)::int AS n FROM jobs WHERE structured_metadata->>'enriched_at' >= $1`, [todayIso()]),
  ]);
  return { pending: pending.rows[0].n as number, done_today: today.rows[0].n as number, needs_roles: scope.needsRoles };
}

export async function embedPending(): Promise<number | null> {
  const s = await storedEmbed();
  if (!s.enabled || !(await vectorReady())) return null;
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n FROM jobs j LEFT JOIN job_embeddings e ON e.job_id = j.id AND e.model = $1
     WHERE j.status = 'active' AND j.is_flagged = false AND j.hidden_reason IS NULL AND e.job_id IS NULL`, [embedModel()]);
  return rows[0].n;
}

// ---------------------------------------------------------------- the background run

export interface EnrichProgress {
  phase: 'enriching' | 'embedding' | 'waiting' | 'paused'; started_at: string; done: number; total: number;
  tokens_in: number; tokens_out: number; backoff_until: string | null; errors: { at: string; text: string }[];
}
let progress: EnrichProgress | null = null;
let paused: string | null = null; // a key/model problem: no more calls until the settings change
const backoffUntil: Record<'enrich' | 'embed', number> = { enrich: 0, embed: 0 };
const backoffN: Record<'enrich' | 'embed', number> = { enrich: 0, embed: 0 };
let busy = false, again = false, timer: NodeJS.Timeout | null = null, logger: FastifyBaseLogger | null = null;

const note = (text: string) => {
  if (!progress) return;
  progress.errors = [...progress.errors, { at: new Date().toISOString(), text: text.slice(0, 200) }].slice(-5);
};
function backoff(which: 'enrich' | 'embed') {
  const ms = BACKOFF_MS[Math.min(backoffN[which]++, BACKOFF_MS.length - 1)];
  backoffUntil[which] = Date.now() + ms;
  if (progress) progress.backoff_until = new Date(backoffUntil[which]).toISOString();
}

/** What the status route shows: the run in flight, else a back-off or pause the user should know about. */
export function enrichProgress(): EnrichProgress | null {
  if (progress) return progress;
  const until = Math.max(backoffUntil.enrich, backoffUntil.embed);
  if (paused || until > Date.now()) {
    return { phase: paused ? 'paused' : 'waiting', started_at: new Date().toISOString(), done: 0, total: 0, tokens_in: 0, tokens_out: 0,
      backoff_until: until > Date.now() ? new Date(until).toISOString() : null, errors: [{ at: new Date().toISOString(), text: paused ?? 'The provider asked us to slow down; trying again later.' }] };
  }
  return null;
}
export const enrichPausedReason = () => paused ?? lastEmbedError;

/** Settings or the AI config changed: a pause or back-off no longer applies. */
export function resumeEnrichment() {
  paused = null; lastEmbedError = null;
  backoffUntil.enrich = backoffUntil.embed = 0;
  backoffN.enrich = backoffN.embed = 0;
}

type Job = { id: string; company: string; title: string; jd: string; meta: Record<string, unknown> };

async function enrichOne(j: Job, model: { complete: (r: any) => Promise<AiResult>; model: string }) {
  const r = await model.complete({ messages: [{ role: 'user', content: extractionPrompt(j.company, j.title, j.jd) }], json: true, maxTokens: 2048 });
  let parsed: unknown = null;
  try { parsed = JSON.parse(r.text); } catch { parsed = null; }
  const meta = normalizeMetadata(Array.isArray(parsed) ? parsed[0] : parsed, model.model);
  if (progress) { progress.tokens_in += r.usage?.in ?? 0; progress.tokens_out += r.usage?.out ?? 0; }
  if (!Object.keys(meta).length) throw new Error('The AI answer had none of the job fields.');
  // Merged over what the crawler stored (rules, flags, selfhost_board stay); schema_version 2 keeps it on re-listing.
  await pool.query(`UPDATE jobs SET structured_metadata = (structured_metadata - 'enrich_attempts') || $2::jsonb WHERE id = $1`, [j.id, JSON.stringify(meta)]);
}

/** Batches until nothing is pending, the daily cap is reached, or the provider stops us. Returns how many were enriched. */
export async function runEnrichment(log: FastifyBaseLogger): Promise<number> {
  const cfg = await getEnrichConfig();
  if (!cfg.enabled || paused || backoffUntil.enrich > Date.now()) return 0;
  let enriched = 0;
  for (;;) {
    const counts = await enrichCounts();
    const room = cfg.daily_cap - counts.done_today;
    if (counts.pending === 0 || room <= 0) break;
    let ai;
    try { ai = await getProviderFromState(); } catch { break; }
    if (ai.kind === 'none') { paused = 'Enrichment is on but no AI provider is set up. Add one in Settings > AI provider.'; break; }
    progress ??= { phase: 'enriching', started_at: new Date().toISOString(), done: 0, total: Math.min(counts.pending, room), tokens_in: 0, tokens_out: 0, backoff_until: null, errors: [] };
    progress.phase = 'enriching';
    const p: unknown[] = [];
    const scope = await scopeSql(cfg.scope, (v) => `$${p.push(v)}`);
    const { rows } = await pool.query<Job>(
      `SELECT j.id::text, j.company, j.title, coalesce(j.raw_description, j.cleaned_description, '') AS jd, j.structured_metadata AS meta
       FROM jobs j WHERE ${scope.sql} ORDER BY j.created_at DESC, j.id LIMIT $${p.push(Math.min(cfg.batch_size, room))}`, p);
    if (!rows.length) break;
    let stop = false;
    const queue = [...rows];
    const worker = async () => {
      for (let j = queue.shift(); j && !stop; j = queue.shift()) {
        try {
          await enrichOne(j, ai);
          enriched++;
          progress!.done++;
          backoffN.enrich = 0;
        } catch (err) {
          if (err instanceof AiCallFailed && err.code === 'rate_limited') { stop = true; backoff('enrich'); note(err.message); break; }
          if (err instanceof AiNotConfigured || (err instanceof AiCallFailed && (err.code === 'key_rejected' || err.code === 'model_not_found'))) {
            stop = true; paused = err.message; note(err.message); break;
          }
          note(`${j.company}: ${err instanceof Error ? err.message : 'failed'}`);
          await pool.query(`UPDATE jobs SET structured_metadata = jsonb_set(structured_metadata, '{enrich_attempts}',
            to_jsonb(COALESCE((structured_metadata->>'enrich_attempts')::int, 0) + 1)) WHERE id = $1`, [j.id]).catch(() => undefined);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(Number(process.env.AI_CONCURRENCY) || 2, rows.length)) }, worker));
    if (stop) break;
  }
  if (enriched) {
    log.info({ enriched }, 'Self-host enrichment batch run finished');
    await refreshRankIfStale().catch(() => undefined); // the promoted columns For you ranks on just changed
  }
  return enriched;
}

async function runEmbeddings(log: FastifyBaseLogger): Promise<void> {
  if (backoffUntil.embed > Date.now()) return;
  const e = await refreshEmbedder();
  if (!e || !(await vectorReady())) return;
  const pending = await embedPending();
  // One index, one model: vectors of another label (an earlier provider or model) go before this run.
  await pool.query('DELETE FROM job_embeddings WHERE model <> $1', [e.label]);
  await pool.query('DELETE FROM profile_embeddings WHERE model <> $1', [e.label]);
  if (!pending) {
    await runEmbeddingLocked(log); // still embeds a changed profile and prunes closed jobs
    return;
  }
  progress = { phase: 'embedding', started_at: new Date().toISOString(), done: 0, total: pending, tokens_in: 0, tokens_out: 0, backoff_until: null, errors: progress?.errors ?? [] };
  const watch = setInterval(() => void embedPending().then((n) => { if (progress && n !== null) progress.done = Math.max(0, pending - n); }).catch(() => undefined), 2000);
  try {
    lastEmbedError = null;
    await runEmbeddingLocked(log);
    if (lastEmbedError) note(lastEmbedError);
    else backoffN.embed = 0;
  } finally {
    clearInterval(watch);
  }
}

async function tick() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      await withRunLock(ENRICH_LOCK, async () => {
        try {
          await runEnrichment(logger!);
          await runEmbeddings(logger!);
        } catch (err) {
          logger?.warn({ err: (err as Error).message }, 'Self-host enrichment run failed');
        } finally {
          progress = null;
        }
      });
    } while (again);
  } finally {
    busy = false;
  }
}

/** POST /v1/selfhost/enrichment/run, a settings change, or the end of a crawl: run now (or right after the current run). */
export function kickEnrichment(log: FastifyBaseLogger) {
  logger ??= log;
  void tick();
}

/** bootSelfhost: register the embedder and check every TICK_MS (after a crawl, new jobs are pending; the cap resets daily). */
export function startSelfhostEnrichment(log: FastifyBaseLogger) {
  logger = log;
  void refreshEmbedder().catch(() => undefined);
  if (timer) return;
  timer = setInterval(() => void tick(), TICK_MS);
  timer.unref();
  setTimeout(() => void tick(), 5_000).unref();
}

/** Tests: wait for the run in flight. */
export async function enrichIdle() { while (busy) await new Promise((r) => setTimeout(r, 20)); }
