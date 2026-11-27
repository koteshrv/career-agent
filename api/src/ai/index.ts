/**
 * STUB written by the api-core agent so the self-host routes compile and test. The real module is the api-ai agent's
 * (branch selfhost/sh-api-ai, contract section 7): on merge, take theirs. This keeps the same exports and shapes
 * (setAiConfigHooks, getProviderFromState, saveAiConfig, testProvider) with no provider behind them.
 */
export type AiKind = 'gemini' | 'openai_compat' | 'anthropic' | 'none';
export const AI_KINDS: readonly AiKind[] = ['gemini', 'openai_compat', 'anthropic', 'none'];
export interface AiConfig { kind: AiKind; base_url?: string; model: string; api_key?: string }
export type AiConfigInput = { kind: AiKind; base_url?: string | null; model?: string; api_key?: string | null };
export interface AiRequest { system?: string; messages: { role: 'user' | 'assistant'; content: string }[]; json?: boolean; maxTokens?: number; signal?: AbortSignal }
export interface AiProvider { complete(req: AiRequest): Promise<{ text: string; usage?: { in: number; out: number } }> }
export type ConfiguredProvider = AiProvider & { kind: AiKind; model: string };
export interface AiConfigHooks { loadConfig(): Promise<AiConfig | null>; saveConfig(cfg: AiConfig): Promise<void> }
export class AiHttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) { super(message); }
}

let memory: AiConfig | null = null;
const memoryHooks: AiConfigHooks = { loadConfig: async () => memory, saveConfig: async (c) => { memory = c; } };
let hooks = memoryHooks;
export function setAiConfigHooks(h?: AiConfigHooks) { hooks = h ?? memoryHooks; }

export async function getProviderFromState(): Promise<ConfiguredProvider> {
  const c = (await hooks.loadConfig()) ?? { kind: 'none', model: '' };
  return { kind: c.kind, model: c.model, complete: async () => { throw new Error('AI providers are not built yet (stub)'); } };
}

export async function saveAiConfig(input: AiConfigInput): Promise<void> {
  const bad = (m: string) => new AiHttpError(400, 'invalid_input', m);
  if (!AI_KINDS.includes(input?.kind)) throw bad('Pick an AI provider: gemini, openai_compat, anthropic or none.');
  const base_url = String(input.base_url ?? '').trim() || undefined;
  if (input.kind === 'openai_compat' && !base_url) throw bad('Enter the base URL of the OpenAI-compatible server.');
  if (base_url && !/^https?:\/\/\S+$/i.test(base_url)) throw bad('The base URL must start with http:// or https://.');
  const old = await hooks.loadConfig();
  const api_key = input.api_key === undefined || input.api_key === null ? old?.api_key : String(input.api_key).trim() || undefined;
  await hooks.saveConfig(input.kind === 'none' ? { kind: 'none', model: '' } : { kind: input.kind, base_url, model: String(input.model ?? ''), api_key });
}

export async function testProvider(): Promise<{ ok: boolean; ms: number; error?: string }> {
  return { ok: false, ms: 0, error: 'AI providers are not built yet (stub)' };
}
