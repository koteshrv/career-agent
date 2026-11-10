# AGENTS.md

CareerAgent API (`api.careeragent.fyi`): Fastify 5 + Postgres 16 (pgvector) + Redis, TypeScript, Node 24. Public job index (search, reports, telemetry), accounts, Razorpay billing (two paid tiers, `plus` and `pro`, one-time passes), and the AI layer (`/v1/ai/*`, matching, feed, resume/LaTeX, Telegram, digest, admin). Jobs are loaded by the seeder straight into Postgres (no ingest route here). Overview: [README.md](README.md). Other docs: [docs/README.md](docs/README.md).

## Layout

- `src/app.ts` public routes + policy constants; `src/logos.ts` public company logos (`GET /v1/logos/:company`) with durable Postgres cache (`company_logos`), domain overrides (`company_domains`), 30-day Cache-Control + ETag, SSRF guard (private/loopback/link-local blocking across DNS and redirects, 3s timeout, 64KB cap), and max 2 concurrent outbound fetches; `src/companyAbout.ts` pure deterministic company about paragraph synthesis; `src/stats.ts` public aggregate stats and company detail endpoint (`GET /v1/stats/companies/:slug`) with deterministic factual About summaries and Redis cache; `src/index.ts` boot; `src/migrate.ts` boot-time migration runner; `src/config.ts` env.
- `src/saas/*` accounts, billing, AI, feed, matching, embed, resume/latex, admin, status. `profile.ts` supports optional `resume_text` (max 6,000 chars, first 2,000 chars in profile embedding). `matching.ts` supports paid-only on-demand full-set exact ranking (`POST /v1/matches/rank-all`, `GET /v1/matches/rank-all/status`: cursor streaming, bounded top 3,000 jobs, ~1h freshness TTL in Redis, per-user cooldown `RANK_ALL_DAILY=3`, global concurrency 1; runs off the API event loop in a dedicated Node `worker_thread` with its own PG connection, low CPU yield between batches, lock heartbeat extending 90s TTL every 30s, provable SQL prune for min_score > 30, and `{ scanned, total_estimate }` progress tracking). `src/search/` search: `nlquery.ts` (nl parser), `rank.ts` (pure: word units/slots, `textCond`, `flagsSql`, `scoreCand`, `rankRows`, `suggestions`) and `synonyms.ts` (alias groups); `rankedSearch` in `app.ts` retrieves a recency-bounded candidate pool in two tiers (title, then text), scores it in JS and counts from the same `jobFilter`/`textCond`. A title hit only counts as a title hit when it contains the word itself (a `simple`-config `xm` mask beside the stemmed `tm`): `Development Manager` no longer outranks `Developer` for `developer`. A common word (planner expects 1,000+ title matches) reads its newest K title matches from `idx_jobs_visible_sort` over a window sized from a 3,000-row sample (`windowHits`/`windowSize`/`windowTier` in `rank.ts`, caps `WINDOW_*` in `app.ts`), falling back to the GIN tier; the count of a word the planner expects 10,000+ matches for is answered `total_capped` from `EXPLAIN` alone (`COUNT_SKIP_ROWS`), never a walk of every match. Saved-search/Telegram alerts (`searchWhere` in `followAlerts.ts`) build their text condition with the same `buildPlan` + `textCond` (all words, `match=any` for any), so an alert matches the jobs search lists first; `skills` there is a word, not a filter. The eval has a 16-query collision set (stem-only above an exact title is a violation, collision nDCG@10 ≥ 0.80). Typed words are never required (`must_skills` is the only hard skill filter); `scripts/search-eval.ts` is the golden-set eval (nDCG@10, zero-result rate, p50/p95) and exits non-zero below thresholds, loopback DB only. `src/latex-worker.ts` second image entrypoint. `pii-redact.ts` (pure) redacts emails, phones, address lines, LinkedIn/GitHub/personal-site URLs and the candidate's full name from every prompt in `geminiClient` (ai.ts) and every Gemini embedding request (embed.ts), and restores placeholders in the reply; new outbound LLM calls must go through those. `follows.ts` + `followAlerts.ts` (pure): followed companies (`/v1/follows`, max 10) and saved-search alerts (`/v1/search-alerts`, max 5) for every plan, with a per-row `new_count` since `last_seen_at`; Pro + linked Telegram also get push from `runFollowAlerts` (tail of the `/v1/cron/alerts` pass, `alerts.ts`): per row only jobs created after the `last_checked_at` watermark (indexed), sent by `sendFollowAlerts` (`telegram.ts`) in messages of at most 10 jobs under the same hourly/daily caps and `telegram_alerts` dedupe; the watermark moves only for groups fully delivered. `listing-signals.ts` derives pure badges (old, wide_pay_range, closed, reposted) without DB queries.
- `schema.sql` (full schema for empty DBs) + `migrations/NNNN_*.sql` (applied at boot, in name order, one transaction each).
- `test/` vitest; `openapi.yaml` + `postman/` API reference; `scripts/` one-off tools (`scripts/prefetch-logos.ts` logo prefetcher with Google favicon fallback, heuristic domain resolution, wrong-guess guard, bundled seeding, bounded concurrency, rate limits, host politeness, dry-run & write modes; `scripts/logos-vpn.sh` VPN container orchestrator for safe outbound prefetching); `.github/workflows/` CI + image publish.

## Commands

- `npm run dev` (tsx, :3000), `npm run build`, `npm run typecheck`, `npm run migrate:cli`.
- Fast checks, no DB: `npm run typecheck && npx vitest run -c vitest.pure.config.ts` (only `*.pure.test.ts`).
- Full suite: `npm test`, only against throwaway containers (below).

## Hard rules

- **Never run the default vitest config against a real `DATABASE_URL`.** `test/setup.ts` does `DROP SCHEMA public CASCADE`; the default is localhost:5432, the live Postgres. Use throwaway containers:
  `docker run -d --rm --name x-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55632:5432 pgvector/pgvector:pg16` and `redis:7-alpine` on 56579, then `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55632/postgres REDIS_URL=redis://127.0.0.1:56579 npx vitest run`. Plain `postgres:16-alpine` has no pgvector (some tests skip or fail). Known pre-existing failure: the cron-embed test in `test/saas-ranking.test.ts`.
- **Schema change = two edits**: add to `schema.sql` (tests build from it) AND a new `migrations/NNNN_*.sql` (next number; header comment, idempotent, no BEGIN/COMMIT, `SET LOCAL lock_timeout`, no table rewrites on big tables). Migrations run at every boot, so a bad one takes prod down. Note `schema.sql` still creates `job_submissions`, which 0069 drops.
- Pi is a logical replica: DDL does not replicate. Apply new DDL on the Pi first (see `docs/PI_DDL_ADDENDUM.sql`), then add tables to the publication. See `docs/TWO_HOST.md`.
- New public read-only queries may use `DB.read`; anything touching sessions, billing, quotas or writes stays on the primary.
- Endpoint changes update `openapi.yaml` and `postman/postman_collection.json` in the same commit.
- Never commit `.env`, keys or DB dumps. Never log prompts, profiles, resumes or model output; client IPs are never stored (HMAC keyed by `IP_SALT`).
- Policy constants live near the top of `src/app.ts`; do not hardcode tuning values elsewhere.

## Deploy (do not run unasked)

Push to `main` -> CI (`ci.yml`: typecheck + tests) -> `docker-publish.yml` on `workflow_run` publishes `ghcr.io/koteshrv/career-agent-api:<sha>` and `:latex-<sha>`. Then bump `API_TAG` in `career-agent-infra/hosts/laptop/.env` and in the Pi's `api/.env`, and recreate with `--no-deps`. Web deploys independently and can run ahead of the API: keep API changes backward compatible with older web builds.

## Gotchas

- Plan ids: `free` / `plus` / `pro`; legacy `basic` from old web builds is read as `pro` (billing.ts, admin.ts, credits.ts).
- Rate limiting is skipped when Redis is down (`/health` then says `degraded`); locally nothing sets `TRUSTED_IP_HEADER`, so no limits.
- `api` has no published port in compose by design; the proxy is the only way in.

## Keeping docs current

Any change to behavior, commands, schema, env vars, deploy steps or architecture MUST update this file and the relevant `docs/` file in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (owned by the coordinator; propose lines rather than editing).
