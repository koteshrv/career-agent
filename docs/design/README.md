# CareerAgent design documentation

Design documentation for CareerAgent: what the system is, how each part works, and why it was built that way. It covers the hosted service and the self-host mode (`SELFHOST=1`, `VITE_APP_MODE=selfhosted`, `CRAWLER_MODE=selfhost`).

For running a self-hosted install, start with [docs/ARCHITECTURE.md](../ARCHITECTURE.md) and [api/docs/SELFHOST.md](../../api/docs/SELFHOST.md). Hosted operations (deployment, schedulers, dashboards, runbooks) are not documented here; they live in private ops tooling.

## Reading order

| Page | What it covers |
| --- | --- |
| [00 Overview](00-overview.md) | What the system is, the parts, and where to read next |
| [01 High-Level Design](01-high-level-design.md) | Who uses it, the parts, how they connect, privacy and capacity properties |
| [02 Architecture](02-architecture.md) | Component topology, data flows, trust boundaries, capacity limits and failure modes |
| [03 Technology Stack](03-technology-stack.md) | Runtimes, frameworks, data stores, AI models and payments, with versions and source files |
| [04a API LLD: lifecycle, routes, auth](04a-api-lld-lifecycle-routes-auth.md) | How the API boots, the request hooks, the route map, auth and limits |
| [04b API LLD: services, AI, billing](04b-api-lld-services-ai-billing.md) | Credits, the Gemini pool, resumes, billing, alerts |
| [04c API LLD: jobs, search, ranking, SEO](04c-api-lld-jobs-search-ranking-seo.md) | Job feed, Meilisearch, stored ranking, crawler pages |
| [05 Web LLD](05-web-lld.md) | The React app, its admin build, routes, storage and API calls |
| [05b Extension LLD](05b-extension-lld.md) | The Chrome extension: modes, messaging, scan, autofill |
| [06 Seeder LLD](06-seeder-lld.md) | Crawling, enrichment and the write to Postgres |
| [08 Data Model](08-data-model.md) | Schema, migrations and entity relationships |
| [08a Jobs, telemetry, reference data](08a-data-model-jobs-telemetry-reference.md) | Column reference, 18 tables |
| [08b Accounts, billing, AI, referrals](08b-data-model-accounts-billing-ai-referrals.md) | Column reference, 21 tables |
| [08c Ranking, saved items, admin](08c-data-model-ranking-saved-items-admin.md) | Column reference, 34 tables, including self-host tables |
| [09 End-to-End Flows](09-end-to-end-flows.md) | Ten flows and two state machines with sequence diagrams |
| [11 Architecture Decisions](11-architecture-decisions.md) | Why the major choices were made, and what they cost |
| [14 Repo Map and Glossary](14-repo-map-and-glossary.md) | Folder map and the terms used across these pages |

## Conventions

- Paths such as `api/src/app.ts` are relative to the repository root. Line numbers are left out because they go stale; search for the function or constant named next to the path.
- Values that change often (prices, model names, limits) are not repeated; each page points to the source file that holds them.
- `[INFERRED]` marks a detail that was not re-checked against the code. `[UNKNOWN]` marks something the original notes left open.
- Mermaid diagrams render on GitHub; each one has an italic caption below it.
