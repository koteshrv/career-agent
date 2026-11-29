# 00 Overview

- **Purpose**: entry point to the CareerAgent design documentation: what the system is, what each part does, and where to read next.
- **Audience**: engineers new to the codebase.
- **Paths**: every `api/`, `web/`, `seeder/`, `extension/` path in these pages is a folder of this repository.

CareerAgent is a job-search product that reads company hiring boards directly, enriches each posting, and lets people search, rank, evaluate and apply.
A Fastify API (Node 24) backed by Postgres 16 with pgvector and Redis serves a React web app and a Chrome extension (`api/AGENTS.md`, `api/docker-compose.yml`).
A Python seeder fetches and enriches postings and writes them straight into Postgres (`seeder/database/pg.py`).
The hosted deployment at [careeragent.fyi](https://careeragent.fyi) puts a CDN / edge cache in front of the web app and the API, keeps the database and API on one host, and runs the crawler on a separate worker host.

> **Self-host mode.** The same code also runs as a single-user, local install (`docker compose up`): `SELFHOST=1` for the API, `VITE_APP_MODE=selfhosted` for the web build and `CRAWLER_MODE=selfhost` for the seeder. There is no hosted account system, billing or edge cache there. See [docs/ARCHITECTURE.md](../ARCHITECTURE.md) and [api/docs/SELFHOST.md](../../api/docs/SELFHOST.md). The pages below describe the hosted deployment unless they say otherwise.

## 1. Parts of the system

| Part | Folder | What it does | Detail page |
| --- | --- | --- | --- |
| API | `api/` | About 200 HTTP routes: search, accounts, AI evaluation and drafting, billing, alerts, cron endpoints, admin. | 04a, 04b, 04c |
| Web app | `web/` | React SPA (job search, pipeline, resume tools, billing) plus an admin console. | 05 |
| Extension | `extension/` | Chrome MV3 extension (WXT): scores postings on other sites, autofills applications. | 05b |
| Seeder | `seeder/` | Fetches thousands of boards (curated plus enumerated, including Indian government sources), extracts and enriches postings, upserts into `jobs`. | 06 |
| Bridge | `bridge/` | Optional host process for self-host: exposes a locally logged-in AI CLI as an OpenAI-compatible endpoint. | [BRIDGE_SECURITY](../BRIDGE_SECURITY.md) |
| Private ops tooling | not in this repo | Dashboards, compose files, timers and release scripts for the hosted deployment. | none |

Search: Meilisearch serves an India-only jobs index; outside India the API falls back to Postgres full-text or a frozen full index (see page 04c and `api/docs/MEILISEARCH.md`).

## 2. How a job reaches a user

```mermaid
flowchart LR
  Boards["Company hiring boards"] --> Seeder["seeder"]
  Seeder -->|"direct upsert (seeder_writer)"| PG[("Postgres")]
  PG --> API["api"]
  Redis[("Redis")] --- API
  API --> Web["web"]
  API --> Ext["extension"]
```

*Jobs enter only through the seeder's direct database write; the API has no job-ingest route.*

The API has no `POST /v1/jobs` route and the `job_submissions` table was dropped in migration 0069 (`api/migrations/0069_drop_job_submissions.sql`), so the seeder's `_push_via_api` path is legacy.
Ranking pre-computes scores per user into `user_rank_scores`; embeddings live in `job_embeddings` (page 04c).

## 3. Where to read next

| If you need | Read |
| --- | --- |
| The big picture and boundaries | 01 HLD, 02 Architecture |
| Versions and libraries | 03 Stack |
| A route, auth rule or service | 04a, 04b, 04c |
| Tables, columns, migrations | 08 Data Model |
| End-to-end behaviour (sign-in, billing, alerts, ranking) | 09 Flows |
| Why something is the way it is | 11 Architecture Decisions |
| Terms and repo layout | 14 Repo Map and Glossary |

## 4. Conventions in this documentation

- Claims cite a repo-relative path, for example `api/src/app.ts`. Line numbers are left out on purpose because they drift; search for the symbol instead.
- `[INFERRED]` marks a deduction not stated in code.
- Secrets are never shown; only variable names appear.
- Hosting specifics (hosts, networks, accounts) are deliberately generic. This repository is public; the hosted deployment's operations live in private tooling.
