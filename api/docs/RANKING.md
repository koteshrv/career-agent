# Rank all: how the stored ranking works

Code: `src/saas/rank-store.ts` (contract, hashes, `ensureRank`, status), `rank-worker.ts` (scoring), `rank-build.ts` (scheduler), `matching.ts` (read path). Table and state: migration 0081 (`user_rank_scores`, `user_rank_state`).

## What a user gets

Each signed-in user has one stored list of jobs scored against their profile. `GET /v1/matches/candidates` reads it (an indexed read, instant); `POST /v1/matches/rank-all` and `GET /v1/matches/rank-all/status` queue and report the build.

**Scope.** The profile's hard filters: active, not flagged, not hidden, no exclude term in the title or company, work mode, and `open_to` (else preferred cities and country). (Experience range is no longer a hard server band; it is a soft preference scored in `matchScore`). Scope never depends on the toolbar.

**Depth, by plan** (chosen when a build starts, from `getSubscription`; `status.scan` reports it):

| Plan | Depth (`scan`) | What is scored |
|---|---|---|
| Plus | `candidates` | The newest `RANK_CANDIDATES` (3,000) jobs in scope whose skills overlap the profile's, plus the newest 3,000 whose title matches the target roles or skills (about 5,000 after the union); the best 5,000 by score are kept. The old `skill_overlap` mode, same SQL conditions. |
| Free | `basic` | The same pools at a fifth of the size (600 each); the best 1,000 by score are kept (`depthCap`). |
| Pro | `full` | Every active job in scope (about 350,000 on the live corpus), walked in `(created_at, id)` batches of `RANK_BATCH` (5,000). |

The scorer is the same for both (`matchScore` on title, skills, years, seniority). The embedding-similarity bonus (up to +10 points) is on for every plan; it only orders rows that already cleared the base score and never gates one. `skills_missing` never lists skills.json entries typed `other` (mentoring, leadership, UX design...): they still count when matched, but are not shown as gaps.

## What is stored

Per user and version, one row per job with base score (no similarity) at least `RANK_STORE_FLOOR` (55; lower when the profile's `min_score` bar is lower), keeping the best `RANK_STORE_MAX` (10,000) by shown score. A build writes a new version beside the served one and flips `user_rank_state.version` when complete, then deletes the old rows, so readers always see a finished list. The AI score in `user_job_scores` still overrides the estimate at read time.

**Cursor and incremental pass.** `scored_through` (+ `_id`) is how far the scan has seen. A build moves it every batch (a crash resumes from it). Every `RANK_INCR_EVERY_S` (10 min) the incremental pass scores jobs newer than the cursor into the served version for users seen in the last 30 days, with the same depth: Pro scores every new job in scope, Free and Plus only new jobs whose skills or title match (the same conditions, without the 3,000 cap, since a delta is small). Jobs younger than `RANK_LAG_S` (120 s) wait for the next pass.

## What triggers a rebuild

`scoreHash` over: skills (in order), target roles, excludes, preferred cities, work mode, country, years (`total_yoe` / fresher), experience preferences (`yoe_pref_min`, `yoe_pref_max`), `open_to`, the storage floor, the **depth** (`full`/`candidates`/`basic`), the score version, and the profile-embedding hash (a re-embedded resume rescores). Headline, summary, pay, notice, digest and alert settings are not in it. A plan change therefore rebuilds on the next request that checks the user's rank state (upgrade: a full scan; downgrade: back to candidates).

Pacing: a changed hash is debounced `RANK_DEBOUNCE_S` (60 s) and never starts sooner than `RANK_MIN_GAP_S` (600 s) after the previous build started. After `RANK_DAILY_EDITS` (10) hash changes in a UTC day the gap is one hour. Edits in between fold into the one queued build. The first build runs at once. `force: true` is limited by `RANK_FORCE_COOLDOWN_S`.

## Toolbar filters read the stored rows only

`q`, company, country, workplace type, posted within, cities, years and seniority are applied at read time by joining `jobs` against the stored rows. They narrow the list; they cannot reach outside it. A job that is not in the stored scope (outside the profile's hard filters, below the floor, past the best 10,000, or, on Free and Plus, not among the candidates) never appears however the toolbar is set. Free and Plus lists are therefore shallower than Pro's by design.

## Freshness in the default order

The default ('Best match') order of `rankedPage` is `shown + adj DESC`, then shown, estimate, similarity, date, id, where `adj` is computed at read time in `ORDER BY` from the posted date (`COALESCE(posted_at, created_at)`): up to +5 points at age 0, fading linearly to 0 at 7 days; 0 from 7 to 21 days; then -1 per 4 days past 21, capped at -12 (reached at 69 days) (`freshnessAdj` / `freshnessSql`, constants `FRESH_*`/`STALE_*` in `matching.ts`). Nothing is stored and nothing is rebuilt: a job's adjustment ages by itself. The shown/stored score, the `min_score` gate, `newest` and `ai` sorts and pagination are unchanged (the list's membership and `total` are the same; only the order within it). An equal-fit job under a day old beats one 8+ days old by ~5 points; a 32-day-old posting is down ~2.75 and a 41-day-old one 5 (a 32-day-old 98 sat near the top before); 17 points more fit beats the whole swing. `CANDIDATES_VERSION` went 4 -> 5 (and 7 -> 8 for the steeper stale penalty) only so Redis bodies ordered the old way are not served beside new ones. Sorting 10,000 synthetic rows with the expression took ~100 ms vs ~55 ms without (throwaway Postgres, includes row generation); not measured on the real tables or the Pi.


## Company type in the default order

The 'Best match' order is `shown + freshness + tier DESC`. `tier` comes from `company_tier` (migration 0089, keyed `lower(btrim(company))`): product +3, MNC +2, service +1, startup/other/unlisted 0 (`TIER_BOOST` / `tierSql` in `matching.ts`). Read-time only, like freshness: shown score, `min_score` gate, `newest`/`ai` sorts and membership are unchanged. Seeded from an LLM classification of the ~10k most-listed companies (confidence >= 2); the long tail is unlisted (0). Correct a company with an UPDATE on its row. `CANDIDATES_VERSION` 6 -> 7. Job boards and aggregators (Jobgether, Himalayas, RemoteOK, We Work Remotely, ZipRecruiter) are tier `other`, so they get no boost.

`company_tier.industry` (it_software, banking_finance, pharma_healthcare, manufacturing, ...; list in `nlquery.ts` `INDUSTRIES`) and tier also drive filters: `company_type` and `industry` on `GET /v1/jobs` (Postgres, Meilisearch via a `company_key IN` list from `search/companytier.ts`) and on the For you list (`CandidateFilters`), and `industry` on `GET /v1/companies` (with per-industry counts).

## Measured

Pi, one CPU, owner profile (country IN):

| | wall | CPU | rows scanned |
|---|---|---|---|
| `candidates` (Free/Plus, measured as `skill_overlap`) | ~10 s | ~3 s | ~5.4k |
| `full` (Pro) | ~89 s | ~69 s | ~147k (after the provable SQL prune) |

The first real full build in production took 3 m 49 s wall, scanned 344,682 jobs, stored 10,000 rows (683 kB). Timings of the candidates mode after this change were not re-measured on the Pi; the figure above is the earlier `skill_overlap` measurement (see [ESTIMATE_VALIDATION.md](ESTIMATE_VALIDATION.md)). `scripts/measure-rank-store.ts` measures on a throwaway database.

## Tuning env

## Other countries (migration 0083)

The stored list covers the profile's own scope (its country, or `open_to`). Asking `GET /v1/matches/candidates?country=XX` for a country outside it (a profile with no country covers none, its list is the best 10,000 worldwide) queues a separate build for that country (`user_rank_country`): the profile's rules with that country replacing country/open_to and without the home cities, written in place under `version = -id` (the base swap and purge never touch negative versions), Pro scanning every job there, Free and Plus the skill/title candidates. The response's `rank.country` is `{code, state: ready|running|limit|unavailable, ranked, progress}`; until `ready` the profile's own list is returned. Rows are served while `built_hash` equals the user's current hash (a profile change deletes and rebuilds them) and refreshed in place after a day. Pro only, with no limit on how many countries; every other plan gets `limit`. The admin user page (GET /v1/admin/users/:id, `ranking`) shows the stored list and each country's state, counts and build time. The stored list's body also carries `total`, the count of the list under the request's filters.

`RANK_STORE_FLOOR`, `RANK_STORE_MAX`, `RANK_CANDIDATES`, `RANK_BATCH`, `RANK_DEBOUNCE_S`, `RANK_MIN_GAP_S`, `RANK_DAILY_EDITS`, `RANK_FORCE_COOLDOWN_S`, `RANK_INCR_EVERY_S`, `RANK_ACTIVE_DAYS`, `RANK_LAG_S`, `RANK_TICK_S`.

## Score shape and duplicates (RANK_SCORE_VERSION 3, CANDIDATES_VERSION 6)

`matchScore` (`matchscore.ts`): the user's experience preferences (`yoe_pref_min`, `yoe_pref_max`) define target range `[lo, hi]` (defaulting to `[total_yoe, total_yoe]`). A job whose required experience overlaps the range incurs no penalty. Outside the range, gaps are measured from the nearest edge. A job asking for more years than the range covers costs `EXP_UNDER` (6) points per year under its minimum, capped at `EXP_UNDER_MAX` (24), on top of the experience part. The seniority penalty similarly checks whether the job level falls within the range of levels mapped by `profileLevel`. The weighted base plus similarity bonus is passed through `spread` (unchanged to 70, then a soft ceiling at 85, so strong matches keep their order instead of clipping; RANK_SCORE_VERSION 4, fitted to AI labels in [ESTIMATE_VALIDATION.md](ESTIMATE_VALIDATION.md#recalibration-2026-11-26)); the seniority and experience penalties come off after it. The shown score is at most 84 in practice (85 is the asymptote). `RANK_SCORE_VERSION` bumped to 3 so every stored list rebuilds.

Results are deduplicated at read time (`search/dedupe.ts`): the same company (`companyKey` of `displayCompany`, entity suffixes like 'North America'/'India'/'Inc' ignored), title and location (letters and digits) is one result, the freshest kept in the first place, in the search pool (before the page is cut), the no-word search page and the candidates list. Counts (`total`) are not deduplicated by this text rule (the SQL `total` already counts one row per job group), so `total` is never below the rows served; pinned in `test/rank-store.pure.test.ts`. Explore/cities stats return the jobs with no city separately as `unspecified` (`/v1/stats/explore` `unspecified.city`, `/v1/cities` `unspecified`), additive to the legacy 'No city listed' row. `displayCompany` (`companyName.ts`) cleans the company name on every job object (`withGroupInfo`, candidates) without touching stored data.

## AI reviewed filter and order

`GET /v1/matches/candidates?evaluated=1` (alias `ai_only=1`) keeps only jobs that have a stored AI score in `user_job_scores` (still under `min_score`); `sort=ai` orders by that score, highest first, unreviewed last. Both read the same stored list and change no plan limit or depth. Before the stored list is built, the stage 1 fallback applies the filter to the jobs it returns.

## Query operators in `GET /v1/jobs` free text

An uppercase `OR` outside quotes and a leading `title:` are parsed before the word/synonym layer (`src/search/operators.ts`); see docs/MEILISEARCH.md. Quoted phrases and leading minus are untouched.
