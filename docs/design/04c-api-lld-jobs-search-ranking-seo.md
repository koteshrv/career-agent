# 04c API LLD: Jobs, Search, Ranking and SEO

- **Purpose**: low-level design of the jobs index, Meilisearch-backed text search (with a Postgres full-text fallback outside India), tsvector and trigram indexes, query parsing, two-stage vector ranking, background stored ranking (`user_rank_scores`), listing visibility rules, statistical snapshot rollups, sharded sitemaps, and the SSRF-guarded logo pipeline.
- **Audience**: backend engineers.
- **Source files**: `api/src/app.ts`, `api/src/search/{rank,nlquery,synonyms,dedupe,pay,operators,facets}.ts`, `api/src/saas/{rank-store,rank-worker,rank-build,matching,embed,matchscore,listing-signals,status}.ts`, `api/src/stats.ts`, `api/src/meili/*`, `api/docs/MEILISEARCH.md`, `api/src/seo.ts`, `api/src/logos.ts`, `api/src/jobPageLogo.ts`, `api/migrations/*`, `api/docs/RANKING.md`, `api/docs/SYSTEM_DESIGN.md`.

The API serves search and semantic discovery over a corpus of hundreds of thousands of active postings.
Free-text and sector search is served by Meilisearch (live India index `jobs_in`, frozen world index `jobs`), with PostgreSQL full-text as the fallback for searches outside India; feeds without search words stay on PostgreSQL.
It also uses pgvector cosine similarity, background stored ranking for signed-in candidates, strict listing visibility filters, statistical rollups, sharded sitemaps, and an SSRF-protected company logo cache.

> **Self-host mode.** The self-host install uses the same schema and search code. Meilisearch is part of the compose stack; if it is unset, text search returns 503 `search_unavailable`. Account-bound parts (stored ranking by plan, billing tiers) are not used. See `api/docs/SELFHOST.md`.

---

## 1. Index architecture and relational schema

Searchable postings are in the `jobs` table, populated by direct upsert from the seeder enricher (`seeder/database/pg.py`). PostgreSQL provides full-text, trigram, vector and visibility indexing. The authoritative column list is `api/schema.sql` plus `api/migrations/`; pages 08 to 08c cover it.

### Core columns of `jobs`

- `id`: UUID primary key, default `gen_random_uuid()`.
- `job_fingerprint`: VARCHAR(64) unique content hash.
- `title`, `company`: TEXT, not null.
- `location`: TEXT, raw text such as "Bengaluru, Karnataka, India".
- `cities`: TEXT[], normalized canonical cities from `structured_metadata->'cities'` (migration `0030_promoted_job_columns.sql`).
- `country_code`: VARCHAR(2), ISO 3166-1 alpha-2.
- `workplace_type`: `onsite`, `hybrid`, `remote`.
- `employment_type`: `full_time`, `internship`, `contract`, `part_time`.
- `seniority`: `intern`, `entry`, `mid`, `senior`, `lead`, `director`, `executive`.
- `job_category`: for example `software_engineering`, `data_science`.
- `skills`: TEXT[] of canonical lower-case skill tokens.
- `raw_description` (scraped) and `cleaned_description` (sanitized markdown, migration `0008_cleaned_description.sql`).
- `structured_metadata`: JSONB (salary min/max/currency, notice period days, benefits).
- `status`: `active`, `expired`, `closed`.
- `is_flagged`: BOOLEAN, community moderation flag.
- `hidden_reason`: TEXT; non-null means the seeder or an admin suppressed the posting.
- `group_id`: VARCHAR(64), clusters identical multi-location postings (migration `0032_job_groups.sql`).
- `search_tsv`: tsvector of the full posting text (migrations `0011_search_full_posting_text.sql`, `0020_jobs_search_tsv_trigger.sql`).
- `created_at`, `posted_at`: TIMESTAMPTZ; `posted_at` is the source-reported publication time.

### PostgreSQL indexes

- `idx_jobs_search_tsv` (`0011_search_full_posting_text.sql`): GIN on `search_tsv`.
- `idx_jobs_title_tsv` (`0031_jobs_title_tsv_index.sql`): GIN on `to_tsvector('english', coalesce(title, ''))`.
- `idx_jobs_location_trgm` (`0078_location_trgm_index.sql`): GIN trigram on `location`, for fuzzy city matching.
- `idx_jobs_company_trgm` (`0016_beta_audit_indexes.sql`): trigram GIN on `LOWER(company)`, for substring matching.
- `idx_jobs_visible_sort` (`0052_visible_sort_index.sql`): partial B-tree on `(COALESCE(posted_at, created_at) DESC NULLS LAST, id)` where `status = 'active' AND is_flagged = false AND hidden_reason IS NULL`. Powers the default feed and recency windows.
- `idx_jobs_visible_nocity` (`0082_jobs_visible_nocity_index.sql`): partial index over active listings where `cities IS NULL`.
- `idx_job_embeddings_hnsw` (`0018_two_stage_ranking.sql`): HNSW on `job_embeddings(embedding vector_cosine_ops)`. Embeddings live in `job_embeddings`, not in `jobs`.

---

## 2. Search architecture and query processing

Text search is routed by `searchJobRowsUncached` in `api/src/app.ts`, called by the `GET /v1/jobs` handler. Query parsing is in `api/src/search/nlquery.ts`; the Postgres planner and ranker are in `api/src/search/rank.ts`.

### Meilisearch routing (current)

- Text or sector searches need Meilisearch (`isMeiliEnabled` in `api/src/meili/config.ts`, `MEILI_URL` set); otherwise the API answers 503 `search_unavailable`.
- India searches read the live index `jobs_in` (`MEILI_SEARCH_INDEX`, falling back to `MEILI_INDEX`). They never fall back to Postgres: a Meilisearch failure returns an error.
- Searches whose `countries` filter is set and excludes IN read the frozen full index `jobs` (`MEILI_WORLD_INDEX`, default `jobs`, no longer synced). If that throws, Postgres full-text runs (`search_tsv @@ websearch_to_tsquery('english', ...)`) and the response carries `search.note = 'slower_outside_india'`.
- Requests with no search words and no sector use the Postgres feed path (`api/src/feedSnapshots.ts` or `idx_jobs_visible_sort`).
- Index settings (`api/src/meili/sync.ts`): searchable `title, skills, company, desc`; sortable `posted`; `maxTotalHits` 5000; `proximityPrecision` `byAttribute`; typo tolerance of one typo from 6 letters and two from 10, off on `skills`; ranking rules `words, typo, proximity, attribute, sort, exactness, posted:desc`; `searchCutoffMs` 1500; `matchingStrategy` `last` per query. Descriptions are capped at 10,000 characters (`DESC_CHARS` in `api/src/meili/mapper.ts`).
- Sync: `startMeiliSync` (`api/src/meili/sync.ts`, started from `api/src/index.ts`) runs every minute under advisory lock 727282 with a 5 s cursor overlap and batch size `MEILI_SYNC_BATCH` (default 500; raise it on a bigger host). The nightly reconcile runs in the 04 UTC hour (`RECONCILE_HOUR_UTC`) under lock 727283. Sync scope is India only (`IN_SCOPE_SQL`). Detail: `api/docs/MEILISEARCH.md`.
- Operators and facets (`api/src/search/operators.ts`, `api/src/search/facets.ts`): an uppercase `OR` in `q` makes alternatives (max 5, reported as `search.operators.or`) and a leading `title:` restricts the match to the title (`operators.title`). `facets=` (a comma list of `workplace_type`, `seniority`, `job_category`, `employment_type`, `skills`, `sector`) returns counts from Meilisearch's facet distribution, most frequent first, `skills` cut to the top 20, on the first page of a Meilisearch search only; the index allows 200 values per facet sorted by count (`MEILI_MAX_VALUES_PER_FACET`). `applyMeiliSettings` sends only the settings that differ, and `GET /v1/admin/meili` reports `settings_drift` (`api/src/meili/drift.ts`). Unknown query parameters and values come back as `ignored_params` and `ignored_values` (with `did_you_mean`).
- `sort=recent` differs by path. Without words, Meilisearch is not involved and Postgres orders by `created_at DESC, id`. With a search (`GET /v1/jobs?sort=recent&q=`), the API takes the 1,000 most relevant Meilisearch hits, drops hits whose words match only as a prefix (`exactness.matchingWords`, so "cred" does not match "credit"), then sorts them by `posted` descending. `total` is Meilisearch's count, scaled; `max_depth` is the pool size.
- Depth and page limits (`api/src/app.ts`): `MAX_SEARCH_DEPTH` equals `DEFAULT_FEED_SIZE`, `FILTERED_SEARCH_DEPTH` 10,000, `BROAD_SEARCH_DEPTH` 2,000, `FILTERED_PAGE_SIZE` 50, default page max 20; search results are cached for `SEARCH_CACHE_MS` (5 minutes). Read the constants before relying on them.

### Postgres planner and ranker (legacy path)

[INFERRED] The units below (`buildPlan`, `rankRows`, the Step 1, Step 2 and Stage 2 pipeline) describe `api/src/search/rank.ts`. `app.ts` still imports from it, but the live Postgres fallback is the plain `websearch_to_tsquery` query above. Whether every export is still reachable was not re-checked; treat this as historical design. Words typed by a user were treated as units rather than hard SQL filters.

### Natural-language query parser (`nlquery.ts`)

- `filtersFromParams(query)`: extracts structured filters from URL query arguments (`cities`, `yoe_min`, `yoe_max`, `salary_lpa_min`, `salary_lpa_max`, `notice_max_days`, `seniority`, `job_category`, `employment_type`). Canonicalizes city names through the `CITY_LOOKUP` dictionary.
- `parseQuery(raw)`: a deterministic regex and vocabulary parser that splits strings such as `"react developer bangalore 3-5 yrs 20 lpa remote ok"` into structured constraints and residual text.
  - Detects 60+ Indian cities and aliases (`CITY_DEFS`).
  - Identifies experience patterns (`"3-5 yrs"`, `"4+ yoe"`, `"fresher"`) and Indian salary terms (`"20 lpa"`, `"15-25 lakhs"`).
  - Identifies workplace modes (`"remote"`, `"hybrid"`, `"wfh"`).
  - Drops common stop phrases while preserving composite technical tokens (`"node.js"`, `"c++"`, `".net"`).
  - [INFERRED] `company_type` extraction exists in the vocabulary but is parked as `NL_NOOP` because the jobs schema has no employer classification column.
- The web client has its own copy of the parser (`web/src/lib/nlquery.ts`); the free-text `q` is now sent as typed with optional filter hints (page 05).

### Pure query planner (`rank.ts`)

- `tokenize(text)` splits input into words, double-quoted phrases and known multi-word technical concepts (`KNOWN_PHRASES` in `synonyms.ts`). Quoted phrases become distinct units `{ phrase: true, quoted: true }` and disable synonym expansion.
- `buildPlan(terms, extra)` creates a plan of up to 8 distinct units (`MAX_UNITS`). A unit holds slots: the literal word, single- or multi-word synonyms (weight `SYNONYM_WEIGHT = 0.85`), and city column matches for geographic units.
- `surfaceForms(word)` derives unstemmed variations evaluated with the `'simple'` dictionary (`to_tsvector('simple', title)`), so a literal title hit ("React Developer") outranks a stemmer-folded hit.
- `strongestUnits(plan)` picks the most discriminative units to require in SQL `AND` conjunctions, scoring by token length and phrase status and penalizing generic engineering words (`GENERIC_WORDS`).
- `cheapPlan(plan)` and `loosePlan(plan)` are degraded plans for when primary retrieval exceeded its budget. `loosePlan` relaxes quoted-phrase adjacency to word-level conjunctions.

### Former retrieval pipeline (removed from the live path)

Kept for reference. Search ran in two successive retrieval steps to limit GIN scan cost:

1. **Step 1, focused index retrieval**: evaluate `textCond` against `idx_jobs_title_tsv`; with large result volume apply a recency window (`windowTier`) over `idx_jobs_visible_sort`; rank candidates with `rankRows()`.
2. **Step 2, full posting text**: if Step 1 returned `<= STEP2_THRESHOLD` (30) candidates, expand to the `search_tsv` GIN index; append Step 2 rows after Step 1 rows.
3. **Stage 2, partial match recovery**: if full matches did not fill the page, compute document frequency and `idf = rarity(df, COUNT_CAP)` to downweight common words, then drop the rarest unit and search single-unit hits.

### Scoring and interleaving rules

- Base points: title hit 10, skills hit 6, anywhere (body) hit 3, times slot weight 0.85 for synonyms.
- Full coverage: matches hitting every unit score `>= 1000` (`FULL_SCORE`); +200 if all units are in the title, +100 if all are in title or skills.
- Company diversity: each additional job from the same company costs `PER_COMPANY_PENALTY = 0.7` points, capped at 10 jobs (`MAX_COMPANY_PENALTY`).
- Group deduplication: identical multi-location postings sharing `group_id` collapse to the freshest representative (`dedupeRows` in `api/src/search/dedupe.ts`).

---

## 3. Two-stage matching engine

Personalized scoring uses a two-stage hybrid architecture (`api/src/saas/matching.ts`, `api/docs/SYSTEM_DESIGN.md`):

```mermaid
flowchart TD
    Profile["User profile and embedding"] --> Stage1["Stage 1: candidate pool retrieval"]
    JobsDB[("jobs table")] --> Stage1

    subgraph S1["Stage 1 (pgvector and heuristic index scan)"]
        Stage1 --> VLookup["Vector cosine distance<br/>job_embeddings.embedding vector(768)"]
        Stage1 --> SOverlap["Skills overlap and title match<br/>skills overlap OR search_tsv"]
        VLookup --> S1Pool["Candidate pool (about 3,000 jobs)"]
        SOverlap --> S1Pool
    end

    subgraph S2["Stage 2 (scoring and ranking)"]
        S1Pool --> MatchScore["Deterministic matchScore()<br/>skills up to 60, experience, seniority penalty up to 25"]
        MatchScore --> EmbedBonus["Cosine similarity bonus<br/>up to 10 points"]
        EmbedBonus --> Spread["spread() soft saturation"]
        Spread --> Freshness["Read-time freshness curve"]
    end

    Freshness --> StoredRank[("user_rank_scores table<br/>top matches per user")]
    StoredRank --> ReadPath["GET /v1/matches/candidates<br/>indexed read"]
```

*Two-stage candidate discovery: vector and index candidate retrieval followed by multi-signal scoring.*

### Stage 1: vector and index retrieval

- 768-dimension embeddings from Ollama `nomic-embed-text` by default (`OLLAMA_EMBED_MODEL` in `api/src/saas/embed.ts`); `EMBED_FALLBACK=gemini` retries on Gemini.
- Cosine distance (`<=>`) over `job_embeddings.embedding`, indexed by `idx_job_embeddings_hnsw`.
- Candidate selection queries `jobs` for listings matching the user's target roles, country constraints or skill intersections, pulling about 3,000 candidates.

### Stage 2: heuristic and semantic rescoring

Evaluated by `matchScore(profile, job, similarity)` in `api/src/saas/matchscore.ts`:

- **Skill match**: profile skills against posting skills and description text through canonical alias mapping (`skillKey`). Sub-linear scaling up to 60 points (`skillBar`).
- **Experience range**: the user's `[yoe_pref_min, yoe_pref_max]` against the job requirement. A shortfall costs 6 points per missing year (`EXP_UNDER = 6`), capped at -24 (`EXP_UNDER_MAX`).
- **Seniority mapping**: titles and metadata map to levels 1 to 5; a mismatch subtracts up to 25 points (`seniorityPenalty`).
- **Vector similarity bonus**: if the candidate clears the base-score floor, cosine similarity adds up to 10 points.
- **Spread compression**: `spread(raw)` is linear up to a knee at 70, then compresses smoothly toward a ceiling of 85 (`KNEE = 70`, `KNEE_SPAN = 15` in `matchscore.ts`). The curve was refit against AI-evaluated scores so that high estimates are not overconfident; scores under 70 are unchanged, so the `min_score` gate keeps the same jobs. `RANK_SCORE_VERSION` (in `rank-store.ts`) and `CANDIDATES_VERSION` (in `matching.ts`) are bumped when the curve changes, which rebuilds stored lists on the next visit. `api/scripts/calibrate-rank-all.ts` is the calibration script.

---

## 4. Stored ranking architecture (`user_rank_scores`)

To avoid runtime scoring latency on interactive listing views, rankings are precomputed asynchronously and persisted in PostgreSQL (`api/src/saas/rank-store.ts`, `api/migrations/0081_user_rank_scores.sql`, `api/docs/RANKING.md`).

### Scan tiers by plan

`depthOf` in `rank-store.ts` assigns scoring depth by subscription tier:

| Plan | Scan mode | Ingestion depth | Storage cap | Description |
| --- | --- | --- | --- | --- |
| Free | `basic` | 600 skills + 600 title candidates | 1,000 rows | Scores the newest 1,200 matching candidates. |
| Plus | `candidates` | 3,000 skills + 3,000 title candidates | 5,000 rows | Scores the newest 6,000 matching candidates (about 5k distinct). |
| Pro | `full` | The entire active corpus | up to `RANK_STORE_MAX` (default 10,000) | Exhaustive batch scan across all active jobs in the target scope. |

### Incremental passes and hash invalidation

- **Hash invalidation**: `scoreHash` (`rank-store.ts`) is a SHA-256 over skills, target roles, excluded terms, preferred cities, workplace mode, country, experience range and plan depth. Any profile change changes the hash and queues a rebuild.
- **Pacing and debounce**: profile changes are debounced by 60 s (`RANK_DEBOUNCE_S`). The minimum gap between builds is 10 minutes (`RANK_MIN_GAP_S`). After 10 edits in a UTC day (`RANK_DAILY_EDITS`), later edits throttle to 1-hour intervals.
- **Atomic version swap**: workers score into a staging version; on completion `user_rank_state.version` flips atomically and previous rows are pruned.
- **Incremental pass**: every 10 minutes (`RANK_INCR_EVERY_S`) a worker scores jobs newer than the `scored_through` cursor for users active in the last 30 days (`RANK_ACTIVE_DAYS`). Listings younger than 120 s (`RANK_LAG_S`) are deferred so the data is complete.

### Multi-country stored ranking (`user_rank_country`)

Migration `0083_user_rank_country.sql` lets Pro users view ranked matches in countries outside their profile country:

- `GET /v1/matches/candidates?country=US` for an Indian candidate queues a country-specific background build.
- Stored under negative version ids (`version = -country_id`) so it cannot collide with home-country swaps.
- Pro has no country limit; Free and Plus are restricted (`rank.country = 'limit'`).

### Candidate filters

`GET /v1/matches/candidates` accepts `evaluated=1` (alias of `ai_only`: only jobs the user has an AI evaluation for) and `sort=ai` (`api/src/saas/matching.ts`). The AI score sort lists only jobs scored at or above `min_score` (70).

### Read-time freshness curve

At read time `GET /v1/matches/candidates` sorts by `shown + freshnessAdj DESC`. The curve is defined in `matching.ts`; in outline, a posting under a week old gets a bonus of up to 5 points that fades to zero, postings of middling age are neutral, and stale postings are penalized at a fixed rate per few days up to a cap. A fresh listing therefore outranks an older posting of identical fit without rewriting any stored rows. The `total` is counted in the same query the page is cut from, so it is never below the rows served (`api/test/ranked-total.pure.test.ts`).

---

## 5. Listing visibility and closure rules

### The visibility predicate

All public searches, feeds, sitemaps and ranking scans apply:

```sql
WHERE status = 'active' AND is_flagged = false AND hidden_reason IS NULL
```

- `status = 'active'`: postings marked `expired` or `closed` by the crawler or admin tools are excluded.
- `is_flagged = false`: postings flagged by community reports are hidden.
- `hidden_reason IS NULL`: postings suppressed by seeder heuristics (junk, ghost, staffing spam) are excluded unless the request passes `include_hidden=1`.

Aggregator-board jobs (consider, getro and remote boards) dated more than 120 days expire with reason `'a'` and are never reopened; postings on a company's own ATS stay open and the For you freshness penalty sinks them instead (`seeder/`).

### Community quality reporting

- `POST /v1/jobs/report` (`api/src/app.ts`) lets users report expired, spam or misleading postings; reports go to `job_reports`.
- Once distinct client reports reach `REPORTS_TO_FLAG_JOB` (3), `is_flagged` flips to `TRUE`, hiding the job from all feeds and searches.

---

## 6. Aggregate statistics and snapshots

### Rollup snapshot engine (`stats_snapshot`)

`api/src/stats.ts` and `api/migrations/0037_stats_snapshot.sql`:

- The scheduled `rollupStats()` runs as one atomic transaction and precomputes faceted distributions over all visible active jobs: `country`, `city` (`unnest(COALESCE(cities, ARRAY['No city listed']))`), `category`, `skill`, `seniority`, `work_mode` and `experience` bands (`0-1`, `2-4`, `5-8`, `9-14`, `15+`). Top companies and popular roles are aggregated via `SLUG` and `ROLE` expressions.
- Readers of `GET /v1/stats/*` read the snapshot in `stats_snapshot`, not the live table.

### Live facet exploration (`/v1/stats/explore`)

- Bounded live filtering across intersecting facets, with a 3 s statement timeout, at most 2 concurrent queries and a Redis cache (300 s TTL). It returns `unspecified: {city: n}`, and `/v1/cities` returns `unspecified: n`.

### Per-job stats (`GET /v1/jobs/:id/stats`)

- `api/src/jobStats.ts`: public counts of `job_view` and `apply_click` events for one job over 30 days from `product_events` (`props->>'job_id'`). A count under 5 (`MIN_COUNT`) is returned as `null`, never who; cached for 10 minutes with `Cache-Control: public, max-age=300`; 400 for a non-UUID id.

---

## 7. SEO and sitemap generation

### Sharding

The sitemap subsystem (`api/src/seo.ts`, routes in `api/src/app.ts`) serves search crawlers over every visible posting.

- Sitemaps are capped at 50,000 URLs per file (`SITEMAP_SHARD`), the protocol limit.
- Rather than full table counts, `getShardStarts()` computes shard boundaries with indexed scans, cached in process memory (`SITEMAP_TTL_MS`, 6 hours).
- `GET /sitemap.xml` and `GET /v1/seo/sitemap.xml` produce the sitemap index linking static routes, `/sitemap-jobs/fresh.xml` (postings from the last 3 days, `FRESH_DAYS`) and shard files `/sitemap-jobs/0.xml` to `/sitemap-jobs/N.xml`. Company and skill pages have their own sitemap shards (`api/src/seoEntities.ts`).
- `GET /sitemap-jobs/:name` streams a `<urlset>` of canonical posting URLs (`/j/:id`), last-modified dates and priorities. Shard XML is kept warm so crawlers get a fast 200.
- `GET /robots.txt` allows `/j/`, `/sitemap.xml` and `/sitemap-jobs/` and disallows the `/v1/` API.

### Schema.org JobPosting JSON-LD

`jobPostingLd(job)` (`api/src/seo.ts`) turns database rows into Google Jobs JSON-LD: title, company and sanitized description; locality, region and telecommute flags (`jobLocationType: "TELECOMMUTE"` for remote); salary and employment types (`FULL_TIME`, `CONTRACTOR`, `INTERN`); and a default `validThrough` window of 30 days (`VALID_THROUGH_DAYS`).

---

## 8. Company logos pipeline and SSRF guard

### Threat model

`GET /v1/logos/:company` (`api/src/logos.ts`) serves employer brand marks. Resolving logos needs outbound HTTP to external domains and landing pages, so the pipeline defends against server-side request forgery.

### SSRF protection

- `isPrivateOrBlockedIp(ip)` rejects private and reserved ranges. IPv4: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16` (link-local and cloud metadata), `172.16.0.0/12`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`. IPv6: `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, and IPv4-mapped addresses.
- `assertSafeHost(hostname)` does a DNS lookup (`dns.promises.lookup(hostname, { all: true })`) and requires every returned A and AAAA record to be a public address. It rejects `.local`, `.internal` and `.localhost`.
- Redirects are validated hop by hop; a hop that resolves to a private or metadata address aborts the fetch.

### Logo resolution order

1. Hardcoded overrides: verified direct URLs in `LOGO_URL_OVERRIDES` (`logos.ts`).
2. Database overrides in `company_logo_overrides` (`api/migrations/0079_company_logo_overrides.sql`).
3. Durable cache in `company_logos` (`api/migrations/0075_company_logos.sql`): served from stored `bytes` and `content_type` when fetched within 30 days; a negative entry (`not_found = true`) returns 404 immediately.
4. A third-party logo service or the domain's root favicon.
5. Job landing-page HTML extraction (`api/src/jobPageLogo.ts`): JSON-LD, OpenGraph `og:image`, `NEXT_DATA` and high-resolution brand `<img>` icons.
6. A headless Chromium (Playwright) fallback in `jobPageLogo.ts` for dynamic ATS pages.

See `api/docs/LOGOS.md`.

### Caching and limits

- `MAX_LOGO_BYTES = 64 * 1024` per image.
- `Cache-Control: public, max-age=2592000, immutable` (30 days) with an ETag.
- At most 2 concurrent outbound logo fetches, to protect host CPU and bandwidth.

---

## 9. Data flow: from `jobs` to the `GET /v1/jobs` response

```mermaid
flowchart TD
    ClientReq["Client: GET /v1/jobs?q=...&cities=..."] --> RouteHandler["Fastify route handler (app.ts)"]

    RouteHandler --> AuthCheck{"Session and quota check"}
    AuthCheck -- "Capped or rate limited" --> QuotaErr["429 or 402 response"]
    AuthCheck -- "Authorized" --> QueryPlan["parseQuery() and filtersFromParams()"]

    QueryPlan --> PlanDecision{"Plan has search terms?"}

    PlanDecision -- "No terms" --> DefaultFeed["Default feed query (feedSnapshots.ts)<br/>feed_snapshot_rows or idx_jobs_visible_sort"]
    PlanDecision -- "Has terms or sector" --> Route["searchJobRowsUncached() (app.ts)"]

    subgraph Retrieval["Search routing"]
        Route --> IndiaQ{"Country filter excludes IN?"}
        IndiaQ -- "No" --> MeiliIn["Meilisearch jobs_in<br/>(error returned on failure)"]
        IndiaQ -- "Yes" --> MeiliWorld["Meilisearch jobs (frozen)"]
        MeiliWorld -- "throws" --> PgFts["Postgres FTS websearch_to_tsquery<br/>note: slower_outside_india"]
        MeiliIn --> Hits["Result rows"]
        MeiliWorld --> Hits
        PgFts --> Hits
    end

    DefaultFeed --> Transform
    Hits --> Transform["Result transformation and decoration"]

    subgraph Transformation["Response shaping"]
        Transform --> GroupInfo["withGroupInfo(): multi-location group consolidation"]
        Transform --> DisplayCo["displayCompany(): strip ATS and legal-entity noise"]
        Transform --> CardCols["Column projection: card metadata, excerpt truncate"]
    end

    Transformation --> FinalResp["200 OK JSON { success, jobs, total, has_more }"]
```

*From database query to JSON response: routing between the feed, Meilisearch and the Postgres fallback, then shaping.*

---

## 10. Related prompts (AI drafting)

The cover letter (180 to 250 words), cold email (90 to 140 words, subject names the role and company) and referral (60 to 100 words) prompts live in `api/src/saas/ai.ts`.
