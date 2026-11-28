# AI providers (self-host)

With `SELFHOST=1` every AI feature (score and bulk score, the background matcher, draft, tailor, resume chat, resume
import, autofill map, draft answer, answer form, evidence table, search-as-filters) runs on the user's own provider
through `src/ai/index.ts`. Without `SELFHOST` none of this is used: the hosted Gemini key/model pool
(`src/saas/gemini-pool.ts`) serves as before.

## The seam

All model calls of `src/saas/ai.ts`, `matching.ts` and `parseQuery.ts` go through one `ModelClient`, `geminiClient()` in
`src/saas/ai.ts`. It redacts PII, then calls `generateOnPool` (hosted) or `runModel(feature, prompt, maxTokens)` from
`src/ai` (`SELFHOST=1`), and restores PII in the reply. Prompts and parsing are the same in both modes. `chain`
(`default`/`answer`) is ignored in self-host: there is one model.

Errors: `AiNotConfigured` (kind `none`) becomes `503 {code: 'ai_not_configured'}` (via `meter()`'s `not_configured`
code and `aiFail()`; parse-query rethrows it); a provider 429 after retries becomes the pool's `AiUnavailable` (503
`ai_unavailable`); any other `AiCallFailed` is 502 `upstream`. The failure `code` (`key_rejected`, `model_not_found`,
`rate_limited`, `upstream`, `network`, `timeout`, `bad_request`, `refused`, `empty`) lands in `ai_requests.error_code`.
In SELFHOST the reply's `error` is the provider's own plain-language reason (`meter()` returns it as `reason`,
`selfhostReason()` in `ai.ts`): the fixed `AiCallFailed` sentence (at most the model name and the provider's host, never
the key, the prompt or the provider's error body), a fixed sentence for an unreadable answer, or "The AI call failed.
Try again." Status and `code` stay as above. Hosted (`SELFHOST` unset) keeps its "No credits were used" wording.
Credits: the seam reserves nothing; `meter()` and caps belong to the SELFHOST auth layer (unlimited account, caps skipped).

Embeddings are off in self-host (`embedLogged` returns null) unless `EMBED_PROVIDER=ollama` (see `src/saas/embed.ts`);
matching then ranks without stage-1 vectors.

## Providers

| kind | endpoint | key | JSON |
|---|---|---|---|
| `gemini` | `{base_url or generativelanguage.googleapis.com/v1beta}/models/{model}:generateContent` | `x-goog-api-key` | the hosted `requestBody` (JSON mode, thinking and temperature per model family; Gemma: no JSON mode, the rule goes in `systemInstruction`) |
| `openai_compat` | `{base_url}/chat/completions` (base_url ends in `/v1`) | `Authorization: Bearer` (optional) | `response_format: json_object`, dropped for good after a 400 (LM Studio); `max_completion_tokens` after a 400 naming it (newer OpenAI models); `<think>` blocks stripped |
| `anthropic` | `{base_url or api.anthropic.com}/v1/messages`, `anthropic-version: 2023-06-01` | `x-api-key` | rule in `system` (no prefill); `max_tokens` = cap + 4096 thinking headroom, `output_config.effort: 'low'`, dropped after a 400 naming it |
| `none` | - | - | every call throws `AiNotConfigured` |

Default models: `gemini-flash-latest` for `gemini`; `claude-sonnet-5-5` for `anthropic` (balanced cost and quality;
the setup UI offers `claude-haiku-5-5` for cheaper bulk scoring); `openai_compat` has none (the user names one).
The per-attempt timeout is 120 s for every feature, chat included (hosted chat stops after 50 s): local models are slow.

`openai_compat` covers Ollama (`http://host.docker.internal:11434/v1`), LM Studio, OpenRouter, Groq, OpenAI and the
CLI bridge (`http://host.docker.internal:8765/v1`, key = bridge token).

Shared behaviour (`provider()` and `post()` in `src/ai/index.ts`):
- per-process FIFO concurrency limit `AI_CONCURRENCY` (default 2), held for the whole call including the JSON retry;
- per-attempt timeout `AI_TIMEOUT_MS` (default 120000), combined with the caller's `AbortSignal` (an abort is rethrown as is, never retried);
- 429, 5xx and network errors retried `AI_RETRIES` times (default 2), backoff 1 s, 2 s, ... with jitter or the provider's `Retry-After`, capped at 20 s;
- JSON mode: `repairJson` (as is, fenced, outermost `{}`/`[]`, trailing commas dropped); still not JSON: asked once more. A reply cut off at the token limit is returned untouched, because `ai.ts` salvages its complete rows;
- nothing is logged; provider error bodies are only pattern-matched, never echoed; messages are plain language and never contain the key.

## Config

`getProviderFromState()` builds the provider from `hooks.loadConfig()` (cached 30 s, reset by `saveAiConfig`).
`setAiConfigHooks({loadConfig, saveConfig})` is called once at boot by the SELFHOST layer with its `selfhost_state`
reader/writer (the key decrypted on load, encrypted on save). The default hook reads `AI_KIND`, `AI_BASE_URL`,
`AI_MODEL`, `AI_API_KEY` and keeps saves in memory (tests, or running without the DB layer).

`saveAiConfig(input)` validates (400 `invalid_input`: kind, model, http(s) base URL without credentials, a key for gemini
and anthropic) and keeps the stored key when `api_key` is omitted only if kind and the origin of base_url are unchanged
(`endpointOrigin`; another endpoint without a new key drops it; `''` clears it). `testProvider()` runs one short
completion and returns `{ok, ms, error?}` without throwing.

## Adding a provider

1. Add the kind to `AiKind`, `AI_KINDS` and `DEFAULT_MODEL`.
2. Add a branch to `providerFor()`: build the request, `post()` it (retries, timeout and abort come with it), throw
   `httpError(s, model, s.attempts)` on a non-2xx, and return `{text, truncated, usage}`. Wrap it in `provider()` for
   the limiter and the JSON fallback.
3. Add stub-server tests to `test/ai-providers.pure.test.ts` (success, its JSON quirk, an error mapping).
