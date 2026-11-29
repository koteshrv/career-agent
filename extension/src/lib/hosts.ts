/**
 * Where the extension may open network connections, for the manifest's connect-src (wxt.config.ts) and for the
 * "is this allowed?" check in mode.ts. A page's CSP cannot change at run time, so every provider the BYOK mode can
 * call is listed here. A provider that is not listed goes through a local proxy (LiteLLM, Ollama, the CLI bridge).
 */
export const API_HOST = 'https://api.careeragent.fyi';

/** Hosts the BYOK provider kinds talk to, and the usual OpenAI-compatible services. */
export const PROVIDER_ORIGINS = [
  'https://generativelanguage.googleapis.com', // gemini
  'https://api.anthropic.com', // anthropic
  'https://api.openai.com', // openai_compat
  'https://openrouter.ai',
  'https://api.groq.com',
  'https://api.mistral.ai',
  'https://api.deepseek.com',
  'https://api.together.xyz',
  'https://api.x.ai',
] as const;

/** Local servers: the CareerAgent server (8080), the CLI bridge (8765), Ollama (11434), LM Studio (1234), any port. */
export const LOCAL_ORIGINS = ['http://localhost:*', 'http://127.0.0.1:*'] as const;

export const connectSrc = (): string[] => ["'self'", API_HOST, ...PROVIDER_ORIGINS, ...LOCAL_ORIGINS];
