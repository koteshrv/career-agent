# Contributing

Thanks for considering a contribution — this project exists to be a shared, community-run resource, and that only works if it's easy for other people to work on.

## Getting set up

See [README.md § Local Development](README.md#local-development) for the full setup (Postgres/Redis via Docker, `npm run dev`, `npm test`).

## Before opening a PR

- **`npm run typecheck` and `npm test` must both pass.** CI enforces this, but running them locally first saves a round trip.
- **Keep the docs in sync.** If you add, remove, or change the shape of an endpoint, update both [openapi.yaml](openapi.yaml) and [postman/postman_collection.json](postman/postman_collection.json). A PR that changes behavior without updating these is incomplete — this has bitten the project before.
- **Schema changes need a migration, not just a `schema.sql` edit.** `schema.sql` is what an empty database gets; an existing deployment gets the files under [migrations/](migrations/) it has not applied yet. Both happen automatically at boot (`src/migrate.ts`). If your change touches the database, add a new `migrations/NNNN_description.sql` (next number in sequence) alongside the `schema.sql` update: a header comment explaining what changed and why, guarded/idempotent statements, and no `BEGIN`/`COMMIT` (the runner wraps each file in a transaction).
- **Write tests for behavior changes**, not just happy paths — the suite (`test/api.test.ts`) runs real requests against a real Postgres and Redis, including concurrent ones, because that is where the bugs in this codebase have been.

## Code style

Match what's already there: comments explain *why* a decision was made (especially anything non-obvious — a security tradeoff, a Postgres-specific gotcha, a concurrency guard), not a restatement of what the code already says. Keep the policy constants (`REPORTS_TO_FLAG_JOB`, `MAX_SEARCH_DEPTH`, `BUDGETS`, etc., near the top of `src/app.ts`) as the single place those numbers live — don't hardcode a tuning value somewhere else.

## Reporting bugs / proposing features

Open a [GitHub Issue](https://github.com/koteshrv/career-agent-api/issues). For a security issue, please don't open a public issue — see below.

## Reporting a security issue

Please don't file a public issue for a security vulnerability. Open a [private security advisory](https://github.com/koteshrv/career-agent-api/security/advisories/new) instead.
