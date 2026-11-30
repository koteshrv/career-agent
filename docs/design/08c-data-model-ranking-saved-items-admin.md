# 08c Ranking, Saved Items, Alerts, Admin and Email

- **Purpose**: column reference for stored ranking, the account workspace (pipeline, drafts, resumes, answers), alerts and follows, autofill, admin and email tables, and the self-host tables.
- **Audience**: backend engineers.
- **Source file**: `api/schema.sql` (the schema of a fresh install; it always includes every file under `api/migrations/`).

34 tables, in the order of `api/schema.sql`. Columns come from the `CREATE TABLE` blocks plus later `ALTER TABLE ... ADD COLUMN` lines (marked in the Note column). Type and constraint text is copied from the file, not interpreted; notes are the file's own inline comments. This page was generated from the file, so check `api/schema.sql` if a column looks wrong.

## `user_job_scores`

10 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `job_id` | UUID | NOT NULL REFERENCES jobs(id) ON DELETE CASCADE |  |
| `score` | INT | NOT NULL CHECK (score BETWEEN 0 AND 100) |  |
| `reason` | TEXT |  |  |
| `scored_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `emailed_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `verdict` | TEXT | CHECK (verdict IN ('PASS', 'MARGINAL', 'FAIL')) | added by ALTER |
| `matches` | JSONB |  | added by ALTER |
| `gaps` | JSONB |  | added by ALTER |
| `source` | TEXT | NOT NULL DEFAULT 'match' CHECK (source IN ('match', 'evaluate')) | added by ALTER |

Table constraints: `PRIMARY KEY (user_id, job_id)`

## `resumes`

12 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `filename` | TEXT | NOT NULL |  |
| `content_type` | TEXT | NOT NULL |  |
| `size` | INT | NOT NULL |  |
| `sha256` | TEXT | NOT NULL |  |
| `storage_key` | TEXT | NOT NULL |  |
| `text` | TEXT |  | extracted by the client (plain text of a .tex) |
| `is_primary` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `name` | TEXT | NOT NULL DEFAULT 'Resume' | shown and renamed by the user (migration 0034) |
| `data` | JSONB |  | structured content tailoring edits (api/src/saas/resume.ts) |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `documents`

11 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `kind` | VARCHAR(32) | NOT NULL | 'tailored_resume', 'cover_letter', 'other' |
| `filename` | TEXT | NOT NULL |  |
| `content_type` | TEXT | NOT NULL |  |
| `size` | INT | NOT NULL |  |
| `sha256` | TEXT | NOT NULL |  |
| `storage_key` | TEXT | NOT NULL |  |
| `job_id` | UUID | REFERENCES jobs(id) ON DELETE SET NULL |  |
| `resume_id` | UUID | REFERENCES resumes(id) ON DELETE SET NULL | the base a tailored resume was made from |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `autofill_label_cache`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `cache_key` | TEXT | PRIMARY KEY | sha256 of the normalized label and options |
| `label` | TEXT | NOT NULL | the normalized label, for inspection |
| `field_key` | TEXT | NOT NULL |  |
| `shape` | TEXT |  |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `platform` | TEXT | NOT NULL DEFAULT '' | added by ALTER |
| `ftype` | TEXT | NOT NULL DEFAULT '' | added by ALTER |

## `push_subscriptions`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `endpoint` | TEXT | NOT NULL UNIQUE |  |
| `p256dh` | TEXT | NOT NULL |  |
| `auth` | TEXT | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `last_ok_at` | TIMESTAMP WITH TIME ZONE |  |  |

## `telegram_links`

5 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE |  |
| `chat_id` | BIGINT | NOT NULL UNIQUE |  |
| `username` | TEXT |  |  |
| `linked_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `blocked_at` | TIMESTAMP WITH TIME ZONE |  | added by ALTER |

## `user_profile_details`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE |  |
| `data` | BYTEA | NOT NULL |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `user_pipeline`

11 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `id` | TEXT | NOT NULL |  |
| `job_id` | UUID | REFERENCES jobs(id) ON DELETE SET NULL |  |
| `status` | TEXT | NOT NULL CHECK (status IN ('SAVED', 'APPLIED', 'INTERVIEWING', 'OFFER', 'ARCHIVED')) |  |
| `applied_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `follow_up_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `followed_up` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `data` | BYTEA | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `source` | TEXT |  | added by ALTER |

Table constraints: `PRIMARY KEY (user_id, id)`

## `user_drafts`

6 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `key_hash` | TEXT | NOT NULL |  |
| `kind` | TEXT | NOT NULL CHECK (kind IN ('resume', 'cover_letter', 'cold_email')) |  |
| `job_id` | UUID | REFERENCES jobs(id) ON DELETE SET NULL |  |
| `data` | BYTEA | NOT NULL |  |
| `saved_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (user_id, key_hash)`

## `user_answers`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `key_hash` | TEXT | NOT NULL |  |
| `data` | BYTEA | NOT NULL |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (user_id, key_hash)`

## `app_feedback`

14 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | REFERENCES users(id) ON DELETE SET NULL |  |
| `kind` | VARCHAR(8) | NOT NULL CHECK (kind IN ('bug', 'job', 'idea', 'other')) |  |
| `message` | TEXT | NOT NULL |  |
| `page_url` | TEXT |  |  |
| `job_id` | UUID | REFERENCES jobs(id) ON DELETE SET NULL |  |
| `contact_email` | VARCHAR(254) |  |  |
| `ip_hash` | VARCHAR(64) | NOT NULL |  |
| `user_agent` | TEXT |  |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `status` | TEXT | NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'handled', 'dismissed')) | added by ALTER |
| `admin_note` | TEXT |  | added by ALTER |
| `handled_by` | TEXT |  | added by ALTER |
| `handled_at` | TIMESTAMP WITH TIME ZONE |  | added by ALTER |

## `saved_searches`

5 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `name` | VARCHAR(80) |  |  |
| `params` | JSONB | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `admin_audit`

6 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `admin_email` | TEXT | NOT NULL |  |
| `action` | TEXT | NOT NULL |  |
| `target` | TEXT |  |  |
| `detail` | JSONB | NOT NULL DEFAULT '{}'::jsonb |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `autofill_reports`

12 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `ats` | TEXT | NOT NULL |  |
| `host` | TEXT | NOT NULL |  |
| `path` | TEXT | NOT NULL | query and fragment stripped, id-like segments generalised to :id |
| `label` | TEXT | NOT NULL |  |
| `canonical` | TEXT | NOT NULL DEFAULT '' | the canonical key the field mapped to, '' for none |
| `reason` | TEXT | NOT NULL |  |
| `field` | JSONB | NOT NULL DEFAULT '{}'::jsonb | { type, tag, role, autocomplete, name, id, options, required } |
| `ext_version` | TEXT |  |  |
| `count` | INT | NOT NULL DEFAULT 1 |  |
| `first_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `UNIQUE (host, label, canonical, reason)`

## `announcements`

11 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | SMALLINT | PRIMARY KEY CHECK (id = 1) |  |
| `rev` | BIGINT | NOT NULL |  |
| `text` | TEXT | NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200) |  |
| `link_href` | TEXT |  |  |
| `link_label` | TEXT |  |  |
| `severity` | TEXT | NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning')) |  |
| `starts_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `ends_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `active` | BOOLEAN | NOT NULL DEFAULT TRUE |  |
| `updated_by` | TEXT |  |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `autofill_label_seen`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `cache_key` | TEXT | NOT NULL REFERENCES autofill_label_cache(cache_key) ON DELETE CASCADE |  |
| `user_hash` | TEXT | NOT NULL |  |
| `seen` | INT | NOT NULL DEFAULT 1 |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (cache_key, user_hash)`

## `telegram_alerts`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `job_id` | UUID | NOT NULL | no FK to jobs: the constraint needs a SHARE ROW EXCLUSIVE lock on jobs, which a long data load holds off at boot |
| `alerted_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (user_id, job_id)`

## `user_page_scores`

13 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `fingerprint` | TEXT | NOT NULL |  |
| `url` | TEXT | NOT NULL |  |
| `title` | TEXT | NOT NULL |  |
| `company` | TEXT | NOT NULL |  |
| `location` | TEXT |  |  |
| `description` | TEXT |  |  |
| `score` | INT | NOT NULL CHECK (score BETWEEN 0 AND 100) |  |
| `verdict` | TEXT |  |  |
| `reason` | TEXT |  |  |
| `matches` | JSONB | NOT NULL DEFAULT '[]' |  |
| `gaps` | JSONB | NOT NULL DEFAULT '[]' |  |
| `scored_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (user_id, fingerprint)`

## `followed_companies`

8 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `company_key` | VARCHAR(120) | NOT NULL | lower(trim(company)): what idx_jobs_active_company is keyed on |
| `company_name` | VARCHAR(120) | NOT NULL |  |
| `push` | BOOLEAN | NOT NULL DEFAULT TRUE |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `last_checked_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `UNIQUE (user_id, company_key)`

## `search_alerts`

8 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `name` | VARCHAR(80) |  |  |
| `params` | JSONB | NOT NULL | same keys as saved_searches.params |
| `push` | BOOLEAN | NOT NULL DEFAULT TRUE |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `last_checked_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `user_rank_scores`

6 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `job_id` | UUID | NOT NULL REFERENCES jobs(id) ON DELETE CASCADE |  |
| `version` | INT | NOT NULL |  |
| `base` | SMALLINT | NOT NULL |  |
| `sim` | REAL |  |  |
| `score` | SMALLINT | NOT NULL |  |

Table constraints: `PRIMARY KEY (user_id, version, job_id)`

## `user_rank_state`

18 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE |  |
| `profile_hash` | TEXT | NOT NULL |  |
| `built_hash` | TEXT |  |  |
| `version` | INT | NOT NULL DEFAULT 0 |  |
| `build_version` | INT | NOT NULL DEFAULT 0 |  |
| `state` | TEXT | NOT NULL DEFAULT 'queued' CHECK (state IN ('idle', 'queued', 'building', 'ready', 'failed')) |  |
| `scanned` | INT | NOT NULL DEFAULT 0 |  |
| `total_estimate` | INT |  |  |
| `started_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `finished_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `scored_through` | TIMESTAMP WITH TIME ZONE |  |  |
| `scored_through_id` | UUID |  |  |
| `run_after` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `attempts` | INT | NOT NULL DEFAULT 0 |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `forced_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `error` | TEXT |  |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |

## `product_events`

11 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `user_id` | UUID | REFERENCES users(id) ON DELETE SET NULL |  |
| `name` | TEXT | NOT NULL |  |
| `props` | JSONB | NOT NULL DEFAULT '{}' |  |
| `route` | TEXT |  |  |
| `status` | INT |  |  |
| `visitor_id` | UUID |  | 0088: anonymous visitor id and approximate location |
| `country` | TEXT |  |  |
| `region` | TEXT |  |  |
| `city` | TEXT |  |  |

## `error_log`

12 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `req_id` | TEXT |  |  |
| `method` | TEXT |  |  |
| `route` | TEXT |  |  |
| `status` | INT |  |  |
| `user_id` | UUID | REFERENCES users(id) ON DELETE SET NULL |  |
| `source` | TEXT | NOT NULL DEFAULT 'api' | 'api' \| 'cron' \| 'client' |
| `message` | TEXT |  |  |
| `body_excerpt` | TEXT |  |  |
| `stack` | TEXT |  |  |
| `ua` | TEXT |  |  |

## `cron_runs`

8 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `job` | TEXT | NOT NULL |  |
| `started_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `finished_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `status` | TEXT | NOT NULL DEFAULT 'running' | 'running' \| 'ok' \| 'error' \| 'timeout' |
| `duration_ms` | INT |  |  |
| `error` | TEXT |  |  |
| `stats` | JSONB |  |  |

## `cost_settings`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `key` | TEXT | PRIMARY KEY |  |
| `value` | JSONB | NOT NULL |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `updated_by` | TEXT |  |  |

## `user_rank_country`

14 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `country` | TEXT | NOT NULL |  |
| `state` | TEXT | NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'building', 'ready', 'failed')) |  |
| `profile_hash` | TEXT |  |  |
| `built_hash` | TEXT |  |  |
| `scanned` | INT | NOT NULL DEFAULT 0 |  |
| `total_estimate` | INT |  |  |
| `attempts` | INT | NOT NULL DEFAULT 0 |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `started_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `finished_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `run_after` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `error` | TEXT |  |  |

Table constraints: `UNIQUE (user_id, country)`

## `email_log`

9 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `campaign` | TEXT | NOT NULL |  |
| `sent_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `provider_id` | TEXT |  |  |
| `status` | TEXT | NOT NULL DEFAULT 'sent' |  |
| `opened_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `clicked_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `notification_id` | UUID | REFERENCES notifications(id) ON DELETE SET NULL | admin broadcast sent as email (0098); unique with `user_id` |

## `app_settings`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `key` | TEXT | PRIMARY KEY |  |
| `value` | JSONB | NOT NULL |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `updated_by` | TEXT |  |  |

## `selfhost_catalog`

10 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | TEXT | PRIMARY KEY |  |
| `company` | TEXT | NOT NULL |  |
| `provider` | TEXT | NOT NULL |  |
| `domain` | TEXT |  |  |
| `country` | TEXT |  |  |
| `url` | TEXT | NOT NULL |  |
| `api` | TEXT |  |  |
| `extra` | JSONB | NOT NULL DEFAULT '{}' |  |
| `source` | TEXT | NOT NULL DEFAULT 'bundled' |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |

## `selfhost_boards`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `catalog_id` | TEXT | PRIMARY KEY |  |
| `selected` | BOOLEAN | NOT NULL DEFAULT TRUE |  |
| `custom` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `added_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |

## `selfhost_crawl_requests`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `board_ids` | TEXT[] |  |  |
| `requested_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `claimed_at` | TIMESTAMP WITH TIME ZONE |  |  |

## `selfhost_crawl_runs`

8 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `started_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT now() |  |
| `finished_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `boards` | INTEGER | NOT NULL DEFAULT 0 |  |
| `jobs_seen` | INTEGER | NOT NULL DEFAULT 0 |  |
| `jobs_new` | INTEGER | NOT NULL DEFAULT 0 |  |
| `jobs_expired` | INTEGER | NOT NULL DEFAULT 0 |  |
| `errors` | JSONB | NOT NULL DEFAULT '[]' |  |

## `selfhost_state`

2 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `key` | TEXT | PRIMARY KEY |  |
| `value` | JSONB | NOT NULL |  |
