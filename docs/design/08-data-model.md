# 08 Data Model

- **Purpose**: how the Postgres schema is organised, how it is applied and upgraded, and how the main tables relate.
- **Audience**: backend engineers adding a table or column, and anyone self-hosting who wants to know what lives in the database.
- **Source files**: `api/schema.sql`, `api/schema.selfhost.sql`, `api/migrations/*.sql`, `api/src/migrate.ts`.

The database is Postgres 16 with the `pgvector` extension. `api/schema.sql` holds 73 tables: 71 plain `CREATE TABLE IF NOT EXISTS` statements, plus `job_embeddings` and `profile_embeddings`, which are created inside a `DO` block so they are skipped when `pgvector` is missing. The column reference is split over three generated pages (see the table below).

> **Self-host mode.** With `SELFHOST=1` the API loads `api/schema.selfhost.sql` instead of `api/schema.sql` (`api/src/migrate.ts`). Self-host also uses five tables of its own: `selfhost_catalog`, `selfhost_boards`, `selfhost_crawl_requests`, `selfhost_crawl_runs` and `selfhost_state`. They are documented on page 08c. See `api/docs/SELFHOST.md`.

## Child pages

| Page | Covers | Tables |
| --- | --- | --- |
| [08a](08a-data-model-jobs-telemetry-reference.md) | Job corpus, crowd telemetry, feed snapshots, company logos and reference data | 18 |
| [08b](08b-data-model-accounts-billing-ai-referrals.md) | Users, identities, sessions, subscriptions, invoices, AI usage, credits and referrals | 21 |
| [08c](08c-data-model-ranking-saved-items-admin.md) | Ranking, saved items, resumes and documents, admin and audit tables, self-host tables | 34 |

The three pages are generated from `api/schema.sql`: each table has a column list (type, constraints, note) and its table-level constraints. Notes are the file's own inline SQL comments; a column added later by `ALTER TABLE` is marked "added by ALTER".

## How the schema is applied

`api/src/migrate.ts` runs at API start. It takes the advisory lock `727274` so concurrent boots are serialised, creates `schema_migrations` if needed, and then:

1. **Empty database** (no `jobs` table): load the whole schema file (`schema.sql`, or `schema.selfhost.sql` in self-host mode) and record every migration file as applied. A schema file may carry a `-- baseline-through: <file>` line, in which case only files up to that name are recorded and the rest still run.
2. **Database with `jobs.cleaned_description` but no `schema_migrations` rows** (a database from before the runner existed): record every migration up to `LAST_MANUAL_MIGRATION` (`0008_cleaned_description.sql`) as applied, then run the rest.
3. **Older than that**: the runner stops with an error asking you to apply `migrations/0006` to `0008` by hand with `psql` first.
4. **Every unapplied file** then runs, in name order, each in its own transaction together with its `schema_migrations` insert. A failing file rolls back alone and stops the boot.

```mermaid
flowchart TD
    A["API starts"] --> B["pg_advisory_lock 727274"]
    B --> C{"schema_migrations<br/>has rows?"}
    C -->|yes| G["run unapplied files in order"]
    C -->|no| D{"jobs table state"}
    D -->|"no jobs table"| E["load schema file,<br/>record baseline migrations"]
    D -->|"has cleaned_description"| F["record up to 0008<br/>as applied"]
    D -->|"older"| X["error: apply 0006 to 0008<br/>with psql, restart"]
    E --> G
    F --> G
    G --> H["each file: BEGIN, run SQL,<br/>insert schema_migrations, COMMIT"]
```

*Migration runner: fresh and legacy databases are baselined once, then every unapplied file runs in its own transaction.*

## Migration files

The `api/migrations/` directory holds 73 files, numbered `0006` to `0094`. Rules of thumb:

- **Additive first.** Migrations add tables and columns, so older API code keeps working on a newer schema (this is what makes a rollback to a previous image safe).
- **Numbers are not contiguous.** Gaps are numbers that were never committed as files: 0025, 0038, 0043 to 0049, 0054 to 0059, 0065, 0086 and 0092.
- **Two numbers are used twice**: `0007` (`0007_intelligence_network.sql` and `0007_job_submissions_staging.sql`) and `0089` (`0089_company_tier.sql` and `0089_user_drafts_referral.sql`). Names sort fine, so both run; just do not assume a number is unique.
- **A new change needs both.** Add a migration file, and add the same change to `api/schema.sql` (and `api/schema.selfhost.sql` if it applies to self-host), so a fresh install and an upgraded one end up the same.

## Known drift between a fresh and an upgraded database

| Item | Fresh install (`schema.sql`) | Upgraded database | Impact |
| --- | --- | --- | --- |
| `allowed_domains` | still created (and seeded) | dropped by `0068_drop_allowed_domains.sql` | An unused table exists on fresh installs. Nothing in `api/src` reads it. |
| `job_submissions` | still created, with indexes | dropped by `0069_drop_job_submissions.sql` | Same: unused on fresh installs; the staging flow it served was removed. |
| `product_events` visitor columns (`0088`) | included in the `CREATE TABLE` | added by `0088_event_visitors.sql` | None. An earlier mismatch here is fixed; the schema file now carries the columns inline. |

Both tables above are still listed in page 08a so the reference matches `api/schema.sql`. Treat them as dead. Removing them from `schema.sql` is a clean-up that needs no migration.

## Entity relationships

Only the main foreign-key links are drawn; the column pages list every constraint.

```mermaid
erDiagram
    users ||--o{ user_identities : "signs in with"
    users ||--o{ sessions : has
    users ||--o{ subscriptions : buys
    subscriptions ||--o{ invoices : bills
    users ||--o{ ai_requests : makes
    users ||--o{ credit_ledger : "earns and spends"
    users ||--o{ resumes : owns
    resumes ||--o{ documents : produces
    users ||--o{ user_pipeline : tracks
    users ||--o{ user_job_scores : "is scored on"
    users ||--o{ user_rank_scores : "is ranked on"
    jobs ||--o{ user_pipeline : "tracked as"
    jobs ||--o{ user_job_scores : "scored as"
    jobs ||--o{ user_rank_scores : "ranked as"
    jobs ||--o{ job_embeddings : "embedded as"
    jobs ||--o{ job_reports : "reported in"
    client_nodes ||--o{ jobs : contributes
    referral_links ||--o{ referral_redemptions : "redeemed as"
```

*Users own their sessions, billing, AI usage, resumes and per-job state; jobs are shared and carry no user data.*

## Conventions

- **Jobs are shared, user state is separate.** `jobs` holds public listings only. Anything a user decides about a job (pipeline stage, score, rank, notes) lives in a table keyed by user and job, so deleting an account never touches the corpus.
- **Triggers.** `jobs.search_tsv` is built by a trigger on write, and a second trigger promotes frequently filtered fields from the JSON detail into real columns. Do not write those columns directly.
- **Idempotent DDL.** Every statement in `schema.sql` is `IF NOT EXISTS` so the file can be re-run safely.
- **Event tables.** `credit_ledger`, `ai_requests` and `webhook_events` record events; the API only inserts into them.
