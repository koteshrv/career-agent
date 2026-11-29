# 14 Repo Map and Glossary

- **Purpose**: map each folder of the monorepo to its job, entry points and key directories, and define the terms used across these pages.
- **Audience**: contributors and backend engineers.
- **Source files**: `api/package.json`, `api/Dockerfile`, `seeder/Dockerfile`, `extension/package.json`, `web/package.json`, `docker-compose.yml`, `AGENTS.md` and the per-folder `AGENTS.md`.

The product is one public repository with four application folders and a few shared top-level files. Each application folder has its own `AGENTS.md`, which says how to build, test and change it. Hosted-only operations (deployment, schedulers, dashboards, runbooks) live outside this repository, in private ops tooling.

## 1. Folders

| Folder | Language and runtime | Entry point | Key directories | Design page |
| --- | --- | --- | --- | --- |
| `api/` | TypeScript, Node 24, Fastify | `node dist/index.js` (`api/Dockerfile`); LaTeX worker `dist/latex-worker.js` (the `latex` build target) | `src/` (app, config, db, redis, migrate), `src/saas/` (accounts, billing, AI, ranking, alerts), `src/search/`, `src/meili/`, `src/selfhost/`, `migrations/`, `docs/`, `test/` | 04a, 04b, 04c, 08 |
| `web/` | TypeScript, React 19, Vite (package name `temp-app`) | `index.html`, `admin.html` | `src/`, `src/admin/` (17 tabs), `content/`, `scripts/` (build and unit tests), `public/` (`robots.txt`, `404.html`, `_redirects`), `openapi.yaml` | 05 |
| `extension/` | TypeScript, WXT, Manifest V3 (version in `extension/package.json`) | `entrypoints/background.ts`, `entrypoints/content.ts`, `entrypoints/sidepanel` | `src/`, `store/`, `tests/` | 05b |
| `seeder/` | Python 3.12 (`seeder/Dockerfile`) | `runner.py`; self-host: `selfhost_runner.py` | `fetcher/`, `extractor/`, `database/`, `config/`, `scripts/`, `sources/`, `providers*.json` | 06 |
| `bridge/` | Node 18+, no dependencies | `bridge/bridge.mjs` | `bridge.test.mjs` | `docs/BRIDGE_SECURITY.md` |
| `docs/` | Markdown | none | `ARCHITECTURE.md` (self-host layout), `UPGRADING.md`, `BRIDGE_SECURITY.md`, `design/` (these pages) | this folder |

Top-level files: `docker-compose.yml` (the self-host stack), `scripts/` (build, smoke test, backup, restore, update), `README.md`, `AGENTS.md`, `CLAUDE.md`. Compose service names, ports, env vars and volumes are shared by `api/`, `web/` and `seeder/`, so change them together.

Licences differ by folder: `api/`, `web/` and `seeder/` are AGPL-3.0, `extension/` and the top-level files are MIT. Check the `LICENSE` file in each folder.

## 2. How the folders depend on each other

```mermaid
flowchart TD
    Seeder["seeder/"] -->|"upserts the jobs table"| DB[("Postgres, schema owned by api/")]
    API["api/"] -->|"owns schema, reads and serves"| DB
    Web["web/"] -->|"HTTPS"| API
    Ext["extension/"] -->|"HTTPS or local API"| API
    Bridge["bridge/"] -.->|"self-host: local AI CLIs"| API
    Ops["private ops tooling"] -->|"deploys and schedules"| API
    Ops -->|"schedules"| Seeder
```

*The API owns the schema; the seeder writes to the database that schema defines; deployment and scheduling are outside this repository.*

`seeder/` writes with the `seeder_writer` role and a `DATABASE_URL` (`seeder/database/pg.py`). The role is created by an operator-side script and is not part of the application code. In self-host mode the seeder is replaced by `seeder/selfhost_runner.py`, which writes the self-host tables directly in Postgres once the API has created them.

## 3. Glossary

| Term | Meaning in this system | Where defined |
| --- | --- | --- |
| ATS | Applicant tracking system hosting a company's job board (Greenhouse, Lever, Workday and others). | `seeder/providers.json` |
| Board / provider | One company's job listing source the seeder fetches. The catalog is split into tiers: curated providers (including official Indian government sources), enumerated providers, and a combined `all` tier. | page 06 |
| Meilisearch | Search engine in front of the jobs index. The live index is India-only (`jobs_in`); other countries query the frozen world index `jobs`, with Postgres full-text only on failure. The admin Search tab compares its counts with Postgres. | `api/src/config.ts`; page 04c; ADR-023 |
| Referral link | The link `/invite/CODE` is the main one; `/r/CODE` still works (CODE is the referral code). | page 05 |
| Deletion tombstone | Extension record `careeragent_deleted_applications` (id to delete time, kept 30 days), returned as `get_state.deleted` so the web app drops the job from the account. | pages 05, 05b |
| Enricher | Seeder container that cleans and structures postings and writes them to Postgres. | `seeder/Dockerfile.enricher`; `seeder/database/pg.py` |
| Fingerprint | `job_fingerprint`, SHA-256 of the canonical URL; the unique key of `jobs`. | `api/schema.sql`; `api/src/app.ts` (`canonicalizeJobUrl`) |
| Job group | One posting repeated per location, grouped by `jobs.group_id`. | `api/migrations/0032_job_groups.sql` |
| Embedding | Vector per active job in `job_embeddings`; the default local model is `nomic-embed-text` via Ollama. | `api/src/saas/embed.ts` |
| Rank store | Precomputed per-user scores in `user_rank_scores`, built by the rank worker and swapped in by version. | `api/src/saas/rank-worker.ts`; Flow 10 |
| Depth | How many scores a plan stores: basic 1,000, candidates 5,000, full up to `RANK_STORE_MAX`. | `api/src/saas/rank-store.ts` |
| Credit | Unit of AI usage, counted in quarters; each AI feature has its own weight. | `api/src/saas/credits.ts`; page 04b |
| Pass | One-time 30-day paid plan (Plus or Pro). | `api/src/saas/pricing.ts` |
| Node token | `cant_` token a self-hosted node sends as `x-node-token`. | `api/src/saas/nodeTokens.ts` |
| Extension token | `cae_` token minted by `POST /v1/auth/extension-token`, valid 7 days. | `api/src/saas/session.ts` |
| Local token | `cas_` token the extension uses in local mode against a self-hosted API. | page 05b |
| Shed | Load shedding: when in-flight requests exceed `SHED_MAX` (default 40, doubled for requests with a session cookie), visitors get a busy page. | `api/src/config.ts`; `api/src/app.ts` |
| `raw` plugin instance | Fastify plugin scope that parses every body as a raw buffer; it holds the digest and mail routes. | `api/src/saas/digest.ts`; `api/src/saas/mail.ts` |
| Bridge | Small host process that lets a self-hosted API call AI command-line tools already signed in on the user's computer. | `bridge/bridge.mjs`; `docs/BRIDGE_SECURITY.md` |
| Self-host mode | The single-user install: `SELFHOST=1` (API), `VITE_APP_MODE=selfhosted` (web), `CRAWLER_MODE=selfhost` (seeder). | `api/docs/SELFHOST.md`; `docs/ARCHITECTURE.md` |
| Private ops tooling | The operator-side repository for hosted deployment, schedulers, dashboards and runbooks; not part of this repository. | not published |
