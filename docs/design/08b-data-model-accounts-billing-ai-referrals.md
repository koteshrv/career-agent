# 08b Accounts, Billing, AI Credits and Referrals

- **Purpose**: column reference for users, sign-in, sessions, plans and payments, AI usage and credits, and referrals.
- **Audience**: backend engineers.
- **Source file**: `api/schema.sql` (the schema of a fresh install; it always includes every file under `api/migrations/`).

21 tables, in the order of `api/schema.sql`. Columns come from the `CREATE TABLE` blocks plus later `ALTER TABLE ... ADD COLUMN` lines (marked in the Note column). Type and constraint text is copied from the file, not interpreted; notes are the file's own inline comments. This page was generated from the file, so check `api/schema.sql` if a column looks wrong.

## `users`

12 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `email` | TEXT | UNIQUE NOT NULL CHECK (email = lower(email)) |  |
| `name` | TEXT |  |  |
| `avatar_url` | TEXT |  |  |
| `email_verified` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `sign_in_method` | TEXT | CHECK (sign_in_method IN ('email', 'google', 'github')) |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `deleted_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `ext_epoch` | INTEGER | NOT NULL DEFAULT 0 | 0070: bumped on sign-out, which revokes the extension tokens signed with the old value. |
| `deleted_email` | BYTEA |  | 0028: set with deleted_at; the original address, encrypted (email itself becomes deleted+<id>@invalid). |
| `referral_code` | TEXT | UNIQUE | added by ALTER |
| `email_opt_out_at` | TIMESTAMP WITH TIME ZONE |  | added by ALTER |

## `user_identities`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `provider` | TEXT | NOT NULL |  |
| `provider_user_id` | TEXT | NOT NULL |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (provider, provider_user_id)`

## `sessions`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | TEXT | PRIMARY KEY |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `expires_at` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `last_seen_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `user_agent` | TEXT |  |  |
| `ip_hash` | TEXT |  |  |

## `email_codes`

5 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `email` | TEXT | PRIMARY KEY |  |
| `code_hash` | TEXT | NOT NULL |  |
| `attempts` | INT | NOT NULL DEFAULT 0 |  |
| `expires_at` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `billing_prices`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `plan` | TEXT | NOT NULL |  |
| `interval` | TEXT | NOT NULL CHECK (interval IN ('month', 'year')) |  |
| `currency` | TEXT | NOT NULL CHECK (currency IN ('INR', 'USD')) |  |
| `amount` | INT | NOT NULL |  |

Table constraints: `PRIMARY KEY (plan, interval, currency)`

## `subscriptions`

16 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | REFERENCES users(id) ON DELETE SET NULL |  |
| `provider` | TEXT | NOT NULL |  |
| `provider_subscription_id` | TEXT | NOT NULL UNIQUE |  |
| `plan` | TEXT | NOT NULL |  |
| `status` | TEXT | NOT NULL CHECK (status IN ('created', 'active', 'past_due', 'canceled')) |  |
| `interval` | TEXT | NOT NULL |  |
| `currency` | TEXT | NOT NULL |  |
| `amount` | INT | NOT NULL |  |
| `current_period_start` | TIMESTAMP WITH TIME ZONE |  |  |
| `current_period_end` | TIMESTAMP WITH TIME ZONE |  |  |
| `cancel_at_period_end` | BOOLEAN | NOT NULL DEFAULT FALSE |  |
| `once` | BOOLEAN | NOT NULL DEFAULT FALSE | 0022: a one-time payment (a Razorpay order id above), no auto-renew. |
| `next_plan` | TEXT |  | 0023: the plan a scheduled switch moved to at current_period_end (older rows only; one paid plan since 0067). |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `invoices`

10 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | TEXT | PRIMARY KEY | provider invoice id, else payment id |
| `user_id` | UUID | REFERENCES users(id) ON DELETE SET NULL |  |
| `subscription_id` | UUID | REFERENCES subscriptions(id) ON DELETE SET NULL |  |
| `provider` | TEXT | NOT NULL |  |
| `amount` | NUMERIC(12, 2) | NOT NULL |  |
| `currency` | TEXT | NOT NULL |  |
| `status` | TEXT | NOT NULL |  |
| `url` | TEXT |  |  |
| `issued_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `payment_id` | TEXT |  | 0023: the Razorpay payment, for refunds |

## `webhook_events`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `provider` | TEXT | NOT NULL |  |
| `id` | TEXT | NOT NULL |  |
| `type` | TEXT | NOT NULL |  |
| `received_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `PRIMARY KEY (provider, id)`

## `ai_credit_usage`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `period_start` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `credits_used` | INT | NOT NULL DEFAULT 0 CHECK (credits_used >= 0) |  |

Table constraints: `PRIMARY KEY (user_id, period_start)`

## `credit_ledger`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | BIGSERIAL | PRIMARY KEY |  |
| `request_id` | UUID | NOT NULL |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `period_start` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `delta` | INT | NOT NULL |  |
| `reason` | VARCHAR(16) | NOT NULL CHECK (reason IN ('reserve', 'refund')) |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

Table constraints: `UNIQUE (request_id, reason)`

## `ai_allowance_usage`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `period_start` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `feature` | VARCHAR(32) | NOT NULL |  |
| `used` | INT | NOT NULL DEFAULT 0 CHECK (used >= 0) |  |

Table constraints: `PRIMARY KEY (user_id, period_start, feature)`

## `ai_credits_used`

3 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `period_start` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |
| `quarters` | INT | NOT NULL DEFAULT 0 CHECK (quarters >= 0) |  |

Table constraints: `PRIMARY KEY (user_id, period_start)`

## `referrals`

8 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `referee_user_id` | UUID | PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE |  |
| `referrer_user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `code` | TEXT | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `rewarded_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `status` | TEXT | NOT NULL CHECK (status IN ('rewarded', 'capped', 'rejected')) |  |
| `reason` | TEXT |  |  |
| `ip_hash` | TEXT |  |  |

## `ai_bonus_credits`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `quarters` | INT | NOT NULL CHECK (quarters > 0) |  |
| `used_quarters` | INT | NOT NULL DEFAULT 0 CHECK (used_quarters >= 0 AND used_quarters <= quarters) |  |
| `reason` | TEXT | NOT NULL |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `expires_at` | TIMESTAMP WITH TIME ZONE | NOT NULL |  |

## `ai_requests`

18 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY | the request id used in credit_ledger |
| `user_id` | UUID | REFERENCES users(id) ON DELETE CASCADE | NULL: the embedding cron (0018) |
| `feature` | VARCHAR(32) | NOT NULL |  |
| `model` | TEXT |  |  |
| `credits` | INT | NOT NULL DEFAULT 0 | credits actually billed |
| `tokens_in` | INT |  |  |
| `tokens_out` | INT |  |  |
| `cost_usd` | NUMERIC(12, 6) |  |  |
| `status` | VARCHAR(16) | NOT NULL | 'ok', 'upstream_error', 'bad_output' |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `thought_tokens` | INT |  | added by ALTER |
| `latency_ms` | INT |  | added by ALTER |
| `attempts` | SMALLINT |  | added by ALTER |
| `models_tried` | TEXT |  | added by ALTER |
| `error_code` | TEXT |  | added by ALTER |
| `credits_q` | INT |  | added by ALTER |
| `input_chars` | INT |  | added by ALTER |
| `output_chars` | INT |  | added by ALTER |

## `user_profiles`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE |  |
| `profile` | JSONB | NOT NULL |  |
| `updated_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `last_alert_at` | TIMESTAMP WITH TIME ZONE |  |  |

## `node_tokens`

7 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `user_id` | UUID | NOT NULL REFERENCES users(id) ON DELETE CASCADE |  |
| `token_hash` | TEXT | NOT NULL UNIQUE |  |
| `label` | TEXT |  |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `last_used_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `kind` | text | NOT NULL DEFAULT 'node' | added by ALTER |

## `profile_embeddings`

5 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `user_id` | UUID | PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE |  |
| `model` | TEXT | NOT NULL |  |
| `embedding` | vector(768) | NOT NULL |  |
| `profile_hash` | TEXT | NOT NULL | sha256 of the embedded profile text |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |

## `referral_links`

12 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `id` | UUID | PRIMARY KEY DEFAULT gen_random_uuid() |  |
| `code` | TEXT | NOT NULL UNIQUE |  |
| `note` | TEXT | NOT NULL DEFAULT '' |  |
| `plan` | TEXT | NOT NULL DEFAULT 'pro' | 0067: was 'basic' |
| `days` | INT | NOT NULL |  |
| `max_redemptions` | INT |  |  |
| `expires_at` | TIMESTAMP WITH TIME ZONE |  |  |
| `active` | BOOLEAN | NOT NULL DEFAULT TRUE |  |
| `created_by` | TEXT |  |  |
| `created_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `kind` | TEXT | NOT NULL DEFAULT 'admin' | added by ALTER |
| `owner_user_id` | UUID | REFERENCES users(id) ON DELETE CASCADE | added by ALTER |

## `referral_clicks`

4 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `link_id` | UUID | NOT NULL REFERENCES referral_links(id) ON DELETE CASCADE |  |
| `at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `ip_hash` | TEXT | NOT NULL |  |
| `ua_class` | TEXT | NOT NULL DEFAULT 'other' |  |

## `referral_redemptions`

6 columns.

| Column | Type | Constraints | Note |
| --- | --- | --- | --- |
| `link_id` | UUID | NOT NULL REFERENCES referral_links(id) ON DELETE CASCADE |  |
| `user_id` | UUID | NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE |  |
| `redeemed_at` | TIMESTAMP WITH TIME ZONE | NOT NULL DEFAULT CURRENT_TIMESTAMP |  |
| `subscription_id` | UUID | REFERENCES subscriptions(id) ON DELETE SET NULL |  |
| `reward_status` | TEXT |  | added by ALTER |
| `reward_credits` | INT | NOT NULL DEFAULT 0 | added by ALTER |

Table constraints: `PRIMARY KEY (link_id, user_id)`
