# Enrichment v2 — field contract (seeder ↔ API)

Shared by the seeder (writes `jobs.structured_metadata`) and the API (reads it, and the
promoted columns derived from it). Change it here first, then both sides.

## Rules

- The AI extracts fields only. It never rewrites, summarises into, or replaces the
  description. `cleaned_description` is produced by `fetcher/jd_markdown.to_markdown`
  (deterministic), never by a model.
- `format_hints` (seeder-local, **not** a pushed key): for items whose `repair()`ed text is
  still flat (`jd_markdown.is_flat`), the batch call also returns up to 40
  `{"at": "<first 3-8 words of a line, copied exactly>", "kind": "heading"|"bullet"|"para"}`
  in text order. `normalize_metadata` validates and caps them; they live in the local
  `structured_metadata` only. `database.db._row_for_sync` / `database.pg.to_params` strip them
  from the pushed metadata and apply them to `cleaned_description` with
  `jd_markdown.apply_format_hints` (pure insertion of breaks, so wording cannot change;
  unmatched hints are skipped).
- Unknown is `null` (or `[]` for lists). Never guess a value the text does not state.
- India first: only jobs that pass the India gate are fetched and enriched.
- `schema_version: 2` marks a v2 record. v1 keys keep their meaning, so old readers work.

## `structured_metadata` keys

| key | type | notes |
|---|---|---|
| `schema_version` | int | `2` |
| `enriched_at` | ISO string | set by code |
| `enrich_model` | string | set by code, e.g. `gemma-4-31b-it` |
| `is_expired` | bool | v1 meaning |
| `core_title` | string | role without level, location, team or req codes: "Senior SDE II - Payments (Bangalore)" → "Software Engineer" |
| `job_category` | enum | `software_engineering`, `data_ai`, `devops_cloud`, `qa_testing`, `security`, `it_support_infra`, `product`, `design`, `sales`, `marketing`, `customer_support`, `operations`, `finance`, `hr`, `legal`, `consulting`, `healthcare`, `core_engineering` (mechanical/civil/electrical/manufacturing), `other` |
| `seniority` | enum | `intern`, `entry`, `mid`, `senior`, `lead`, `manager`, `director`, `executive` (v1 values stay valid) |
| `role_type` | enum | `individual_contributor`, `people_manager` |
| `yoe_min`, `yoe_max` | int\|null | v1 |
| `tech_stack` | string[] | v1: languages, frameworks, tools, platforms. Max 20 |
| `required_skills` | string[] | v1: non-tool skills. Max 15 |
| `employment_type` | enum | `full_time`, `part_time`, `contract`, `internship`, `temporary` |
| `remote_policy` | enum | v1: `onsite`, `hybrid`, `remote` |
| `cities` | string[] | canonical names (Bengaluru, Gurugram, Mumbai, Chennai) |
| `location_country` | ISO-2\|null | v1 |
| `salary_min`, `salary_max` | number\|null | as stated, in `currency` per `salary_period` |
| `currency` | ISO-4217\|null | v1 |
| `salary_period` | enum\|null | `year`, `month`, `hour` |
| `notice_period_days` | int\|null | "immediate joiners" → 0 |
| `shift` | enum\|null | `day`, `night`, `rotational`, `us_hours`, `uk_hours` |
| `degree_required` | enum\|null | `none`, `diploma`, `bachelors`, `masters`, `phd` |
| `degree_fields` | string[] | "B.E./B.Tech in CS/IT" → ["Computer Science", "Information Technology"] |
| `certifications_required`, `benefits` | string[] | v1 |
| `travel_percentage`, `visa_sponsorship`, `has_equity`, `clearance_required` | v1 | |
| `requirements_summary` | string\|null | one or two sentences, ≤ 300 chars, plain text, only facts from the JD |
| `site_fields` | string[] | seeder-provided (not a model field): the keys above whose value the job site itself stated (see Site facts); absent when none |
| `key_points` | string[] | 3–5 items ≤ 120 chars each. Only when `ENRICH_KEY_POINTS=1`; otherwise omitted |

## Site facts (`extractor/site_facts.py`)

Values the job site already states in a structured place beat anything the model reads from the text:
JSON-LD `JobPosting` (`baseSalary`, `employmentType`, `experienceRequirements`, `educationRequirements`,
`jobLocationType`, `skills`, `jobLocation`), labelled header lines the detail modules write under the title
(`Time type:`, `Experience:`, `Years of Experience:`, `Qualification:`, `Skills:` ...), the ATS list record
(`salary`) and Work at a Startup fields (salary, equity, sponsors_visa, min_experience, job_type, skills).
`site_facts(row)` maps them to the keys above and lists them in `site_fields`; anything it cannot read with
certainty is omitted (JSON-LD placeholders such as `0`, `UNAVAILABLE`, an empty currency are unknown). The batch
prompt gives each such posting a `Site facts:` line and the model leaves those keys out; `normalize_metadata(site=...)`
overrides the model for them. A range the site states open-ended ("6+ years", one pay figure) owns its max as `null`.
`tech_stack` / `required_skills` are unions (site values first). Every posting still goes to the model: the
description-only keys (core_title, job_category, seniority, summary, benefits, skills ...) need the text.
Work at a Startup `sponsorsVisa`: "Will sponsor" = true, "US citizen/visa only" = false, "not required" = unknown.

`salary_lpa_min/max` are not model fields: the API derives them (INR, `year`) or leaves them null.

## Promoted columns (API migration, derived by a DB trigger from `structured_metadata`)

`core_title text`, `job_category text`, `seniority text`, `yoe_min int`, `yoe_max int`,
`skills text[]` (lower-cased union of `tech_stack` + `required_skills`, GIN-indexed),
`cities text[]`. The seeder's insert SQL does not change: it writes `structured_metadata`
and the trigger fills the columns.

## Job groups (`jobs.group_id`, API migration 0031)

An employer often posts one job once per location (Accenture: one "Custom Software Engineer"
description 678 times). The seeder sets `group_id` = sha1(company | title without its location
words | description text) via `database/groups.py`; the API shows one result per group (members
listed as locations, each with its own apply link) and treats a NULL `group_id` as a group of one.
Each posting keeps its own row, URL and expiry. Enrichment runs once per group and its metadata is
copied to every member, with `cities` = the union of member locations.

Not grouped (`group_id` NULL): no description, a description that failed the quality check, or text
shared by 5+ different role titles at one company (boilerplate such as Wipro's company intro).
