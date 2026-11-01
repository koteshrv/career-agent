# Two API hosts (Pi + laptop)

Both instances run the same image behind one tunnel. Postgres primary is on the laptop; the Pi holds a logical-replication
subscriber (same schema, all public tables). Redis is shared. Files live in MinIO on the laptop.

## Env

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Primary (writes, users, sessions, billing, cron). |
| `READ_DATABASE_URL` | Optional replica for anonymous reads. Unset: reads use the primary pool. |
| `DB_READ_POOL_MAX` | Read pool size (default 10). |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` | MinIO, e.g. `http://laptop:9000`, region `us-east-1`. Addressing is always path-style. |
| `EMBED_PROVIDER` | `gemini` (default) or `ollama`. |
| `OLLAMA_URL`, `OLLAMA_EMBED_MODEL` (`nomic-embed-text`), `OLLAMA_TOKEN` | Ollama `/api/embed`; the token is sent as a Bearer header. |
| `OLLAMA_EMBED_BATCH` (32), `OLLAMA_EMBED_TIMEOUT_MS` (60000) | Batch size and per-request timeout. |
| `EMBED_FALLBACK=gemini` | Retry a failed Ollama call on Gemini. The result is not stored (different vector space); the run retries later. |

Ollama needs no Gemini keys, pacing or budget; its `ai_requests` rows cost 0. Switching model re-embeds profiles
(`profileHash` includes the model) and jobs (`model` differs).

## Read/write routing

`DB.read(...)` / `readPool` only for anonymous-safe reads that no same-request write feeds: `GET /v1/jobs`,
`/v1/jobs/default`, `/v1/jobs/:id` (job rows and group members), `/v1/companies`, `/v1/countries`, `/v1/stats/*`,
`/v1/status`, `/v1/seo/*` and sitemaps, the default feed and warm caches, and the MCP tools `search_jobs`, `get_job`,
`search_companies`, `get_company`, `similar_jobs`, `market_stats`, `list_filter_values`, `check_jobs_open`, `search`, `fetch`.
Sessions, quotas, users, saves, matches, billing, credits, resumes, drafts, telemetry and cron stay on the primary.
New read-only public queries may use `DB.read`; anything else must not.

## Read-only mode

If the primary is unreachable (ECONNREFUSED, ETIMEDOUT, 57P01, 08xxx, pool connect timeout), the central error handler answers
`503 {"error":"read_only","message":"Writes are temporarily unavailable, please retry shortly"}` with `Retry-After: 30`.
`GET /health` reports `database` (primary) and `read_database`; it is 503 only when both are down, and 200 with status
`degraded` when only one is.

## Deploy order (a migration)

1. Apply it to the subscriber first, so a replicated row never meets a missing column:
   `npm run migrate:cli -- "$READ_DATABASE_URL"` (or `MIGRATE_DATABASE_URL=...`). It needs `DATABASE_URL` set to anything in
   production (config checks it); `node dist/migrate-cli.js <url>` works from the built image.
2. Deploy the API. On boot the primary runs the same migrations (as before) and replication carries the DDL's data.
   Logical replication does not carry DDL, so a table added to the publication must be refreshed on the subscriber.
3. Moving files to MinIO: `STORAGE_DIR=./storage S3_...=... npx tsx scripts/migrate-storage-to-s3.ts` (idempotent; keys
   are the paths under `STORAGE_DIR`). Enabling S3 does not move existing files, and reads of unmoved keys fail.
