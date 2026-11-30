---
title: "Self-hosted CareerAgent FAQ"
label: FAQ
description: "Answers about self-hosting CareerAgent: does it auto-apply, is it free, what leaves your computer, can several people share one install, and how it is built."
date: 2026-11-30
updated: 2026-11-30
order: 13
---

## Does it apply to jobs for me?

No, and it never will. The extension fills in forms with your saved answers and AI-drafted text for you to read; you review and press Submit yourself. There is no auto-apply and no mass applications.

## Is it free?

Yes. It is open source (AGPL-3.0 for the app, MIT for the extension and the stack). You pay only for the AI you choose, or nothing, with a free Gemini key, a local model, or a subscription you already have. The hosted version at [careeragent.fyi](https://careeragent.fyi) is a separate service.

## What leaves my computer?

The crawler's requests to the boards you picked, your AI provider's API calls (with the job and resume text they need), the daily catalog refresh, and the weekly anonymous ping. The extension also sends anonymous stats unless you turn them off. All of it is listed in [telemetry](telemetry.md).

## Can several people share one install?

It is built for one person. Each person should run their own.

## Can I use it from my phone or another computer?

By default only from the computer it runs on. Exposing it on your network needs a compose edit and `SELFHOST_PASSWORD`: see [security](security.md).

## Do I need an AI to use it?

No. Search, filters, the pipeline and autofill from your saved answers work without one. Scores, tailored resumes, drafts and chat need one: [AI options](ai-options.md).

## How is it built?

See [docs/ARCHITECTURE.md](../ARCHITECTURE.md) for the self-host layout, the [design documentation](../design/README.md) for the whole system (architecture, API, web, extension, crawler, data model, flows and decisions), and each folder's README and AGENTS.md.

## Where did the old Python app go?

The first version (FastAPI and SQLite) is in this repository's early history. It is no longer maintained.
