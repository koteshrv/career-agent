-- 0036: node_tokens also holds the tokens an AI assistant uses for POST /v1/mcp/account (src/saas/nodeTokens.ts).
-- Catalog-only (constant default), no table rewrite.

SET LOCAL lock_timeout = '10s';

ALTER TABLE node_tokens ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'node';
