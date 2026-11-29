-- 0066_ai_request_details: what an AI call cost in tokens and time, per request, for per-user tracking (admin /v1/admin/ai-usage).
-- thought_tokens: thoughtsTokenCount (not in tokens_out); latency_ms: wall time of the whole request; attempts / models_tried:
-- the fallback trail ('gemma-4-26b-a4b-it:timeout,gemini-3.5-flash-lite:ok'); error_code: short code (timeout, 5xx, 429, empty,
-- parse, ...), never message text; credits_q: quarter-credits actually charged (credits stays the unit count: jobs scored,
-- or 1 per call); input_chars / output_chars: sizes only. Never content. Nullable, no defaults, no FKs: no table rewrite.
-- The indexes (created_at) and (user_id, created_at) already exist. Idempotent.
SET LOCAL lock_timeout = '15s'; -- fail fast instead of queueing behind a long writer and stalling every other write
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS thought_tokens INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS latency_ms INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS attempts SMALLINT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS models_tried TEXT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS error_code TEXT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS credits_q INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS input_chars INT;
ALTER TABLE ai_requests ADD COLUMN IF NOT EXISTS output_chars INT;
