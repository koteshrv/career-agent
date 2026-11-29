# 08a Jobs, Telemetry and Reference Data

- **Purpose**: column reference for the job corpus, crowd telemetry, feed snapshots, company logos and reference tables.
- **Audience**: backend engineers.
- **Source file**: `api/schema.sql` (the schema of a fresh install; it always includes every file under `api/migrations/`).

18 tables, in the order of `api/schema.sql`. Columns come from the `CREATE TABLE` blocks plus later `ALTER TABLE ... ADD COLUMN` lines (marked in the Note column). Type and constraint text is copied from the file, not interpreted; notes are the file's own inline comments. This page was generated from the file, so check `api/schema.sql` if a column looks wrong.

## `client_nodes`

14 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `node_id` | UUID | PRIMARY KEY |  |
| `app_type` | VARCHAR(16) | NOT NULL | 'docker', 'cli', 'desktop', 'chrome_extension' |
| `app_version` | VARCHAR(32) | NOT NULL | e.g. '1.4.2' |
| `os` | VARCHAR(16) |  | 'linux', 'darwin', 'windows' |
| `arch` | VARCHAR(16) |  | 'x86_64', 'aarch64' |
| `python_version` | VARCHAR(16) |  |  |
| `country_code` | VARCHAR(2) |  | Inferred from CF-IPCountry |
| `ip_hash` | VARCHAR(64) | NOT NULL |  |
| `total_jobs_pushed` | INT | DEFAULT 0 |  |
| `total_jobs_pulled` | INT | DEFAULT 0 |  |
| `trust_score` | NUMERIC(4, 3) | DEFAULT 1.000 | 0.000 to 1.000 |
| `is_quarantined` | BOOLEAN | DEFAULT FALSE |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |

## `jobs`

38 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY |  |
| `job_fingerprint` | VARCHAR(64) | UNIQUE NOT NULL | SHA256(canonical_url); rule in api/src/app.ts canonicalizeJobUrl |
| `company` | TEXT | NOT NULL |  |
| `title` | TEXT | NOT NULL |  |
| `location` | TEXT |  |  |
| `url` | TEXT | NOT NULL |  |
| `apply_url` | TEXT |  | Direct apply form deep-link |
| `ats_provider` | VARCHAR(32) |  | 'greenhouse', 'workday', 'lever', etc. |
| `external_job_id` | TEXT |  | ATS Requisition ID |
| `workplace_type` | VARCHAR(16) | DEFAULT 'onsite' | 'remote', 'hybrid', 'onsite' |
| `country_code` | VARCHAR(2) |  | ISO 3166-1 alpha-2 |
| `employment_type` | VARCHAR(16) | DEFAULT 'full_time' | 'full_time', 'contract', 'internship' |
| `status` | VARCHAR(16) | DEFAULT 'active' | 'active', 'expired', 'archived' |
| `raw_description` | TEXT |  | Markdown/Plaintext (<= 64KB) |
| `cleaned_description` | TEXT |  | AI-extracted clean Markdown summary (<= 64KB) |
| `content_hash` | VARCHAR(64) |  | SHA256(raw_description) |
| `structured_metadata` | JSONB | NOT NULL DEFAULT '{}'::jsonb | Validated AI attributes (<= 16KB) |
| `verification_count` | INT | DEFAULT 1 | Consensus counter |
| `posted_at` | TIMESTAMP WITH TIME ZONE |  | Upstream publication date |
| `last_verified_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |
| `uploader_node_id` | UUID | REFERENCES client_nodes(node_id) ON DELETE SET NULL |  |
| `uploader_ip_hash` | VARCHAR(64) |  | HMAC-SHA256 of the client IP, keyed by IP_SALT |
| `is_flagged` | BOOLEAN | DEFAULT FALSE | Hidden from search after community reports, pending admin review |
| `search_tsv` | tsvector |  | What GET /v1/jobs?q= searches: title, company, the AI summary and the raw posting. Kept by the jobs_before_write trigger (0020) at the end of this file. |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP | added by ALTER |
| `core_title` | text |  | added by ALTER |
| `job_category` | text |  | added by ALTER |
| `seniority` | text |  | added by ALTER |
| `yoe_min` | int |  | added by ALTER |
| `yoe_max` | int |  | added by ALTER |
| `skills` | text[] |  | added by ALTER |
| `cities` | text[] |  | added by ALTER |
| `group_id` | text |  | added by ALTER |
| `hidden_reason` | text | GENERATED ALWAYS AS (structured_metadata->>'hidden_reason') STORED | added by ALTER |
| `apply_process` | text | GENERATED ALWAYS AS (structured_metadata->>'apply_process') STORED | added by ALTER |
| `source` | text | GENERATED ALWAYS AS (structured_metadata->>'source') STORED | added by ALTER |
| `source_url` | text | GENERATED ALWAYS AS (structured_metadata->>'source_url') STORED | added by ALTER |

## `job_reports`

10 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `job_id` | UUID | NOT NULL REFERENCES jobs(id) ON DELETE CASCADE |  |
| `reporter_ip_hash` | VARCHAR(64) | NOT NULL |  |
| `reason` | VARCHAR(32) | NOT NULL | 'dead_link', 'already_closed', 'spam_or_scam', 'incorrect_metadata' |
| `details` | TEXT |  |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |
| `id` | UUID | NOT NULL DEFAULT gen_random_uuid() | added by ALTER |
| `status` | TEXT | NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'handled', 'dismissed')) | added by ALTER |
| `admin_note` | TEXT |  | added by ALTER |
| `handled_by` | TEXT |  | added by ALTER |
| `handled_at` | TIMESTAMP WITH TIME ZONE |  | added by ALTER |

Table constraints: `PRIMARY KEY (job_id, reporter_ip_hash)`

## `allowed_domains`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `domain` | TEXT | PRIMARY KEY |  |
| `is_active` | BOOLEAN | DEFAULT TRUE |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |

## `job_submissions`

18 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `job_fingerprint` | VARCHAR(64) | UNIQUE NOT NULL |  |
| `company` | TEXT | NOT NULL |  |
| `title` | TEXT | NOT NULL |  |
| `url` | TEXT | NOT NULL |  |
| `location` | TEXT |  |  |
| `country_code` | VARCHAR(2) |  |  |
| `workplace_type` | VARCHAR(16) | DEFAULT 'onsite' |  |
| `ats_provider` | VARCHAR(32) |  |  |
| `raw_description` | TEXT |  |  |
| `cleaned_description` | TEXT |  |  |
| `structured_metadata` | JSONB | NOT NULL DEFAULT '{}'::jsonb |  |
| `submitter_ip_hash` | VARCHAR(64) | NOT NULL |  |
| `submitter_node_id` | UUID | REFERENCES client_nodes(node_id) ON DELETE SET NULL |  |
| `submission_count` | INT | DEFAULT 1 |  |
| `status` | VARCHAR(16) | DEFAULT 'pending' | 'pending', 'verified', 'rejected' |
| `last_submitted_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |

## `hiring_telemetry`

9 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `job_fingerprint` | VARCHAR(64) | NOT NULL |  |
| `company_slug` | VARCHAR(128) | NOT NULL |  |
| `applied_at` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `response_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `outcome` | VARCHAR(32) | NOT NULL | 'INTERVIEW', 'REJECTED', 'OFFER', 'GHOSTED' |
| `days_to_response` | NUMERIC(5, 1) |  |  |
| `reporter_hash` | VARCHAR(64) | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |

## `company_intelligence`

10 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `company_slug` | VARCHAR(128) | PRIMARY KEY |  |
| `company_name` | TEXT | NOT NULL |  |
| `total_applications` | INT | DEFAULT 0 |  |
| `interview_count` | INT | DEFAULT 0 |  |
| `rejection_count` | INT | DEFAULT 0 |  |
| `ghost_score` | FLOAT | DEFAULT 0.0 | 0.0 (active response) to 1.0 (pure ghost) |
| `median_response_days` | NUMERIC(5, 1) |  |  |
| `friction_category` | VARCHAR(32) | DEFAULT 'low' | 'low' (Ashby/Lever), 'high' (Workday/Taleo) |
| `sample_questions` | JSONB | DEFAULT '[]'::jsonb |  |
| `last_updated_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |

## `discovered_boards`

6 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `ats_url` | TEXT | UNIQUE NOT NULL |  |
| `provider` | VARCHAR(32) | NOT NULL |  |
| `discovered_by_hash` | VARCHAR(64) |  |  |
| `status` | VARCHAR(32) | DEFAULT 'PENDING_VERIFY' | 'PENDING_VERIFY', 'ACTIVE', 'DEAD' |
| `first_seen_at` | TIMESTAMP WITH TIME ZONE | DEFAULT CURRENT_TIMESTAMP |  |

## `job_embeddings`

6 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `job_id` | UUID | PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE |  |
| `model` | TEXT | NOT NULL |  |
| `dims` | INT | NOT NULL |  |
| `embedding` | vector(768) | NOT NULL |  |
| `input_hash` | TEXT | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `stats_snapshot`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `key` | text | PRIMARY KEY |  |
| `data` | jsonb | NOT NULL |  |
| `updated_at` | timestamptz | NOT NULL DEFAULT now() |  |

## `status_checks`

5 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `component` | TEXT | NOT NULL |  |
| `at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `ok` | BOOLEAN | NOT NULL |  |
| `latency_ms` | INT |  |  |

## `incidents`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `title` | TEXT | NOT NULL |  |
| `body` | TEXT | NOT NULL DEFAULT '' |  |
| `severity` | TEXT | NOT NULL DEFAULT 'minor' CHECK (severity IN ('info', 'minor', 'major')) |  |
| `component` | TEXT |  |  |
| `started_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `resolved_at` | TIMESTAMP WITH TIME ZONE |  |  |

## `feed_snapshot_meta`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `key` | TEXT | PRIMARY KEY | "<country>\|<workplace>\|<days>", e.g. "IN\|remote\|7", "\|\|0" = no filter |
| `built_at` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `n` | INT | NOT NULL | rows stored (< 2001 means the list is complete) |
| `digest` | TEXT | NOT NULL | md5 of the ordered ids: an unchanged list is not rewritten |

## `feed_snapshot_rows`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `key` | TEXT | NOT NULL |  |
| `pos` | INT | NOT NULL | 0-based rank |
| `job_id` | UUID | NOT NULL |  |
| `posted_at` | TIMESTAMP WITH TIME ZONE |  | COALESCE(posted_at, created_at) of the job when ranked |

Table constraints: `PRIMARY KEY (key, pos)`

## `company_logos`

9 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `company_key` | VARCHAR(120) | PRIMARY KEY |  |
| `content_type` | VARCHAR(64) |  |  |
| `bytes` | BYTEA |  |  |
| `fetched_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `not_found` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `low_res` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `width` | INTEGER |  |  |
| `height` | INTEGER |  |  |
| `via` | TEXT |  |  |

## `company_domains`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `company_key` | VARCHAR(120) | PRIMARY KEY |  |
| `domain` | TEXT | NOT NULL |  |
| `source` | TEXT | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `company_logo_overrides`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `company_key` | VARCHAR(120) | PRIMARY KEY |  |
| `image_url` | TEXT | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `company_tier`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `company_key` | VARCHAR(120) | PRIMARY KEY |  |
| `tier` | TEXT | CHECK (tier IN ('product','mnc','service','startup','other')) |  |
| `industry` | TEXT |  |  |
