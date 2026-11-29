/**
 * Optional enrichment and embeddings of the self-hosted app (Settings > Enrichment & embeddings; API
 * /v1/selfhost/enrichment). Pure data and helpers with no app imports, so scripts/enrichment.test.ts runs it in node.
 */
export type EnrichScope = 'profile' | 'all';
export interface EnrichConfig { enabled: boolean; batch_size: number; daily_cap: number; scope: EnrichScope }
export type EmbedKind = 'same' | 'gemini' | 'openai_compat' | 'ollama';
export interface EmbedConfig { enabled: boolean; kind: EmbedKind; base_url: string | null; model: string; has_key: boolean; dims: number }
export interface EnrichProgress {
  phase: 'enriching' | 'embedding' | 'waiting' | 'paused'; started_at: string; done: number; total: number;
  tokens_in: number; tokens_out: number; backoff_until: string | null; errors: { at: string; text: string }[];
}
export interface EnrichStatus {
  enabled: boolean; daily_cap: number; batch_size: number; scope: EnrichScope; pending: number; done_today: number; needs_roles: boolean;
  embed_enabled: boolean; embed_pending: number | null; progress: EnrichProgress | null; problem: string | null;
}
export interface EnrichmentSettings { enrich: EnrichConfig; embed: EmbedConfig; status: EnrichStatus }
export interface EmbedInput { enabled?: boolean; kind?: EmbedKind; base_url?: string; model?: string; api_key?: string }
export interface EnrichmentInput { enrich?: Partial<EnrichConfig>; embed?: EmbedInput }
export interface EmbedTestResult { ok: boolean; ms: number; model?: string; dims?: number; error?: string }

export const ENRICH_DEFAULTS: EnrichConfig = { enabled: false, batch_size: 20, daily_cap: 200, scope: 'profile' };

export interface EmbedChoice { kind: EmbedKind; label: string; hint: string; baseUrl: string; model: string; needsUrl: boolean; needsKey: boolean }
export const EMBED_CHOICES: EmbedChoice[] = [
  { kind: 'same', label: 'Same as my AI provider', hint: 'Gemini, or an OpenAI-compatible server that also serves /v1/embeddings. Anthropic has no embeddings.', baseUrl: '', model: '', needsUrl: false, needsKey: false },
  { kind: 'ollama', label: 'Ollama', hint: 'Runs on your machine, free. Pull nomic-embed-text first.', baseUrl: 'http://host.docker.internal:11434', model: 'nomic-embed-text', needsUrl: true, needsKey: false },
  { kind: 'openai_compat', label: 'OpenAI-compatible', hint: 'Any server with /v1/embeddings that returns 768 numbers (or accepts dimensions=768).', baseUrl: '', model: 'text-embedding-3-small', needsUrl: true, needsKey: false },
  { kind: 'gemini', label: 'Gemini embeddings', hint: 'gemini-embedding-2 at 768 dimensions, the same vectors as careeragent.fyi.', baseUrl: '', model: 'gemini-embedding-2', needsUrl: false, needsKey: true },
];
export const embedChoice = (k: EmbedKind) => EMBED_CHOICES.find((c) => c.kind === k) ?? EMBED_CHOICES[0];

/** What stops the embeddings form from being saved, or ''. `hasKey`: the server already holds a key for this kind. */
export function embedProblem(kind: EmbedKind, f: { baseUrl: string; model: string; apiKey: string }, hasKey: boolean, aiKind?: string): string {
  const c = embedChoice(kind);
  if (kind === 'same' && (aiKind === 'anthropic' || aiKind === 'none' || !aiKind)) return 'Your AI provider has no embeddings endpoint: pick Ollama, Gemini or an OpenAI-compatible server.';
  if (kind === 'same' && aiKind === 'openai_compat' && !f.model.trim()) return 'Enter the embedding model your AI server offers (for Ollama: nomic-embed-text).';
  if (c.needsUrl && !/^https?:\/\/\S+$/.test(f.baseUrl.trim())) return 'Enter the server address, starting with http:// or https://.';
  if (kind !== 'same' && !f.model.trim()) return 'Enter a model name.';
  if (c.needsKey && !f.apiKey.trim() && !hasKey) return 'Paste an API key.';
  return '';
}

// Measured on the hosted pipeline's v2 prompt: about 1,100 tokens of instructions plus up to ~2,500 of description in,
// ~400 out per job. A local model is free; a paid one is not.
export const TOKENS_IN_PER_JOB = 3500;
export const TOKENS_OUT_PER_JOB = 400;

/** "about 6.4M": rounded token counts for the warning. */
export function approxTokens(n: number): string {
  if (n >= 1_000_000) return `${(Math.round(n / 100_000) / 10).toLocaleString('en-US')}M`;
  if (n >= 1000) return `${Math.round(n / 1000).toLocaleString('en-US')}k`;
  return String(n);
}

/** The cost/time warning for `pending` jobs at `cap` a day. */
export function enrichEstimate(pending: number, cap: number) {
  const days = pending > 0 && cap > 0 ? Math.ceil(pending / cap) : 0;
  return { tokensIn: pending * TOKENS_IN_PER_JOB, tokensOut: pending * TOKENS_OUT_PER_JOB, days };
}

export function enrichPhaseText(p: EnrichProgress): string {
  if (p.phase === 'enriching') return 'Enriching jobs with AI';
  if (p.phase === 'embedding') return 'Embedding jobs for matching';
  if (p.phase === 'waiting') return 'Waiting: the provider asked us to slow down';
  return 'Enrichment paused';
}

/** Validates the two numbers of the form ('' when fine). */
export function enrichProblem(batch: number, cap: number): string {
  if (!Number.isInteger(batch) || batch < 1 || batch > 100) return 'Batch size is a whole number from 1 to 100.';
  if (!Number.isInteger(cap) || cap < 1 || cap > 100_000) return 'The daily limit is a whole number from 1 to 100,000.';
  return '';
}
