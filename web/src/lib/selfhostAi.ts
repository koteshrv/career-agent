/**
 * AI provider choices of the self-hosted app. Pure data and helpers (no imports of app code), so scripts/selfhostAi.test.ts runs it in node.
 * Everything that is not Gemini or Anthropic is `kind: 'openai_compat'` plus a base URL; the CLI bridge is one of those.
 */
export type AiKind = 'gemini' | 'openai_compat' | 'anthropic' | 'none';
export type PresetId = 'gemini' | 'anthropic' | 'ollama' | 'lmstudio' | 'openrouter' | 'groq' | 'bridge' | 'custom' | 'none';

export interface AiPreset {
  id: PresetId;
  label: string;
  /** One line under the choice. */
  hint: string;
  kind: AiKind;
  baseUrl: string;
  model: string;
  needsKey: boolean;
  /** The key field's name when it is not a provider's API key (the bridge's own key). */
  keyLabel?: string;
  /** Where to get a key, or the app to run. */
  link?: { href: string; text: string };
}

// `host.docker.internal` is how the api container reaches the host (the compose file maps it).
export const AI_PRESETS: AiPreset[] = [
  { id: 'gemini', label: 'Google Gemini', hint: 'A free key from Google AI Studio is enough.', kind: 'gemini', baseUrl: '', model: 'gemini-2.5-flash', needsKey: true, link: { href: 'https://aistudio.google.com/apikey', text: 'Get a key' } },
  { id: 'anthropic', label: 'Anthropic Claude', hint: 'An API key from the Anthropic console.', kind: 'anthropic', baseUrl: '', model: 'claude-sonnet-5-5', needsKey: true, link: { href: 'https://console.anthropic.com/settings/keys', text: 'Get a key' } },
  { id: 'ollama', label: 'Ollama', hint: 'Runs on your machine. No key, nothing leaves it.', kind: 'openai_compat', baseUrl: 'http://host.docker.internal:11434/v1', model: 'llama3.1', needsKey: false, link: { href: 'https://ollama.com', text: 'Get Ollama' } },
  { id: 'lmstudio', label: 'LM Studio', hint: 'Start its local server first. No key.', kind: 'openai_compat', baseUrl: 'http://host.docker.internal:1234/v1', model: 'local-model', needsKey: false, link: { href: 'https://lmstudio.ai', text: 'Get LM Studio' } },
  { id: 'openrouter', label: 'OpenRouter', hint: 'One key, many models.', kind: 'openai_compat', baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash', needsKey: true, link: { href: 'https://openrouter.ai/keys', text: 'Get a key' } },
  { id: 'groq', label: 'Groq', hint: 'Fast, with a free tier.', kind: 'openai_compat', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', needsKey: true, link: { href: 'https://console.groq.com/keys', text: 'Get a key' } },
  // The bridge always requires its key; model `default` = the first CLI the bridge finds.
  { id: 'bridge', label: 'My CLI subscription', hint: 'Uses the Claude Code or Antigravity CLI you already pay for. On this computer run `node bridge/bridge.mjs` in the career-agent folder, then paste the key it prints (`--show-token` prints it again).', kind: 'openai_compat', baseUrl: 'http://host.docker.internal:8765/v1', model: 'default', needsKey: true, keyLabel: 'Bridge key' },
  { id: 'custom', label: 'Other (OpenAI-compatible)', hint: 'Any server that speaks the OpenAI chat API.', kind: 'openai_compat', baseUrl: '', model: '', needsKey: false },
  { id: 'none', label: 'No AI for now', hint: 'Everything except tailoring, scoring and chat keeps working.', kind: 'none', baseUrl: '', model: '', needsKey: false },
];

export const presetById = (id: PresetId): AiPreset => AI_PRESETS.find((p) => p.id === id) ?? AI_PRESETS[AI_PRESETS.length - 1];

const trimSlash = (u: string | null | undefined) => (u ?? '').trim().replace(/\/+$/, '');

/** Which choice a saved config is: the preset whose base URL matches, else "Other" for any OpenAI-compatible URL. */
export function presetFor(cfg: { kind: AiKind; base_url?: string | null }): PresetId {
  if (cfg.kind === 'gemini') return 'gemini';
  if (cfg.kind === 'anthropic') return 'anthropic';
  if (cfg.kind === 'none') return 'none';
  const url = trimSlash(cfg.base_url);
  return AI_PRESETS.find((p) => p.kind === 'openai_compat' && p.baseUrl && trimSlash(p.baseUrl) === url)?.id ?? 'custom';
}

export interface AiFields { baseUrl: string; model: string; apiKey: string }

/** The PUT /v1/selfhost/ai body. A blank key is left out, which keeps the stored one. */
export function aiInput(id: PresetId, f: AiFields) {
  const p = presetById(id);
  if (p.kind === 'none') return { kind: 'none' as const };
  return {
    kind: p.kind,
    ...(p.kind === 'openai_compat' ? { base_url: trimSlash(f.baseUrl) } : {}),
    model: f.model.trim(),
    ...(f.apiKey.trim() ? { api_key: f.apiKey.trim() } : {}),
  };
}

/** What stops the form from being saved, or '' when it is fine. `hasKey`: the server already holds a key. */
export function aiProblem(id: PresetId, f: AiFields, hasKey: boolean): string {
  const p = presetById(id);
  if (p.kind === 'none') return '';
  if (p.kind === 'openai_compat' && !/^https?:\/\/\S+$/.test(f.baseUrl.trim())) return 'Enter the server address, starting with http:// or https://.';
  if (!f.model.trim()) return 'Enter a model name.';
  if (p.needsKey && !f.apiKey.trim() && !hasKey) return p.keyLabel ? `Paste the ${p.keyLabel.toLowerCase()}.` : 'Paste an API key.';
  return '';
}

/**
 * The bridge key from a URL fragment `#bridge_key=<key>` (the ready link bridge/bridge.mjs prints), or null. Only a
 * plausible token is taken (URL-safe characters, 8-256 long): anything else is ignored.
 */
export function bridgeKeyFromHash(hash: string | null | undefined): string | null {
  const m = /^#bridge_key=([^&]*)$/.exec(hash ?? '');
  if (!m) return null;
  let key: string;
  try { key = decodeURIComponent(m[1]).trim(); } catch { return null; }
  return /^[A-Za-z0-9._~-]{8,256}$/.test(key) ? key : null;
}
