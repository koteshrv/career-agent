---
title: "How the self-hosted CareerAgent job crawler works"
label: Crawler
description: "The CareerAgent crawler fetches public job listings from the career sites and ATS boards you pick, from your own connection, politely and without AI. Schedule, limits and run history."
date: 2026-11-30
updated: 2026-11-30
order: 5
---

The `crawler` container fetches the public job listings of the boards you selected, from your own internet connection, and writes them to your database. There is no shared index in a self-hosted install: your jobs are the boards you chose.

## What it does and does not do

- **Only public endpoints.** It reads each company's own ATS board (Greenhouse, Lever, Ashby, Workday, SmartRecruiters and about 240 adapters in all) or career page. No logins, no CAPTCHA solving, no proxies, no stealth browser tricks.
- **Polite.** A per-site rate limit, 3 boards at a time (`CRAWL_CONCURRENCY`), an honest User-Agent `CareerAgent-selfhost/<version>`, and only as often as your schedule says.
- **No AI.** Job details are extracted by rules. Your AI is used only for what you ask (scores, drafts, chat), plus the optional [enrichment](ai-options.md#optional-enrichment-and-embeddings) if you turn it on.
- **Expiry.** Jobs that vanish from a board that was fetched successfully are marked expired.

## Boards and schedule

Pick boards in the setup wizard or in Settings → Self-host → Boards: presets (India GCCs, Product and startups, IT services, BFSI, Remote-first and more), or search the catalog of more than 1,600 companies.

The crawl runs on a schedule, every 12 hours by default. Change it in Settings → Self-host → Schedule; `0` means manual only. You can start or stop a run by hand from Settings → Self-host → Crawling, which shows live progress while a run is going.

## The board catalog

The catalog of boards (`seeder/providers.json`) ships in the image and is refreshed once a day from GitHub, so new companies and fixed adapters arrive without a rebuild. Set `CATALOG_URL=` (empty) in `.env` to use only the bundled catalog. See [configuration](configuration.md).

## Run history and errors

Settings → Self-host → Crawl runs lists each run and, when you expand it, each board's error. A board that keeps failing usually changed its ATS: please [open an issue](https://github.com/koteshrv/career-agent/issues). The adapters live in `seeder/sources/`, and a pull request that adds or fixes one is welcome. Boards that need a real browser are marked `needs_browser` and are skipped.

For a crawl that finds nothing, see [troubleshooting](troubleshooting.md#a-crawl-finds-0-jobs).
