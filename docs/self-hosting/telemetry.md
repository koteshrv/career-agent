---
title: "What self-hosted CareerAgent sends: telemetry and network use"
label: Telemetry
description: "Exactly what a self-hosted CareerAgent server and the Chrome extension send over the network, which anonymous stats are on by default, and how to turn each off."
date: 2026-11-30
updated: 2026-11-30
order: 11
---

A self-hosted install sends little, and each source has its own off switch. The server sends nothing about your jobs, resume, AI or searches. The extension's stats do include the jobs you save or apply to (see below). The self-hosted web app loads no analytics or third-party scripts.

## Everything that leaves your computer

- The crawler's requests to the boards you picked.
- Your AI provider's API calls, carrying the job and resume text they need.
- The daily board catalog refresh from GitHub (`CATALOG_URL`).
- The server's weekly anonymous ping (below).
- The extension's anonymous stats (below).

## The server's weekly ping

The server sends one request a week to the hosted stats API (`/v1/telemetry/selfhost`):

| Field | Example | What it is |
|---|---|---|
| `install_id` | `3f6c...-...` | a random UUID made at install, not linked to you or your machine |
| `version` | `0.1.0` | the CareerAgent version |
| `ai_kind` | `openai_compat` | `gemini`, `openai_compat`, `anthropic` or `none` (never the key, URL or model) |
| `boards_selected` | `42` | the number of boards you crawl |
| `jobs_active` | `3810` | the number of open jobs in your database |
| `runs_7d` | `14` | crawl runs in the last 7 days |

The receiving API stores no IP address (it keeps only a salted hash for rate limiting). Turn the ping off:

```bash
echo TELEMETRY=off >> .env && docker compose up -d
```

## The extension's anonymous stats

In every mode, including Local server and own key, the extension sends these to the hosted stats API (never to your server) while **Share anonymous stats** is on, which it is by default:

| When | Sent |
|---|---|
| you save a job, or the ATS confirms an application | the posting's URL and `SAVED` or `APPLIED` |
| you open a company in the side panel | the company name as a URL slug |

No sign-in or profile is attached, but the hosted API sees your IP address and timing, so this is your saved and applied job history as a list of anonymous events. Turn it off in the extension: Settings → *Share anonymous stats*.

The extension's autofill field reports (*Help improve autofill*) are **not** sent in Local server or own-key mode: they need a hosted account. The full list is in the [extension README](../../extension/README.md#data-sent).
