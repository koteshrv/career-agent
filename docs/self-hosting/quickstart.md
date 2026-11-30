---
title: "Self-host CareerAgent with Docker Compose"
label: Quickstart
description: "Install CareerAgent on your own computer in two commands with Docker Compose, then walk through the first-run setup wizard: AI, resume, job boards and first crawl."
date: 2026-11-30
updated: 2026-11-30
order: 2
---

This page installs CareerAgent on your own computer with Docker Compose. Check the [requirements](overview.md#requirements) first: Docker and about 5 GB of disk.

## Install

```bash
git clone --branch v0.1.1 https://github.com/koteshrv/career-agent.git && cd career-agent
docker compose up -d
```

Open <http://localhost:8080>. That is all: no `.env` file is needed. The first start pulls the release's three images
(`career-agent-web`, `career-agent-api` and `career-agent-crawler` from `ghcr.io/koteshrv`, for amd64 and arm64, so a
Raspberry Pi 4/5 works too) and creates the database. The newest version is on the
[releases page](https://github.com/koteshrv/career-agent/releases).

To build the images from source instead (a fork, or local changes): `docker compose up -d --build`, about 10 minutes.
Docker without buildx (`docker: unknown command: docker buildx`)? `scripts/build.sh && docker compose up -d` does the
same with plain `docker build`.

Check that everything is up: `docker compose ps` should show every service `healthy`.

The app listens on `127.0.0.1` only, so nobody else on your network can reach it. To change the port, set `CAREERAGENT_PORT` in `.env` ([configuration](configuration.md)).

## First run

The app opens a setup wizard at `/setup`. Every step can be skipped; each one says what stops working if you do.

1. **AI**: pick a provider and press *Test*. See [AI options](ai-options.md). Without one, everything that is not AI (search, filters, the pipeline, autofill from your saved answers) still works.
2. **Resume**: import a PDF, Word, text or LaTeX resume. It is stored in the `data` volume, encrypted.
3. **Boards**: pick presets (India GCCs, Product and startups, IT services, BFSI, Remote-first and more) or search the catalog of more than 1,600 companies and their career sites.
4. **First crawl**: watch it fetch the boards you picked. After that it runs on a schedule, every 12 hours by default (Settings → Self-host → Schedule; 0 means manual only). See [the crawler](crawler.md).

## What next

- Connect the [Chrome extension](extension.md) for fit scores and autofill on real application forms.
- Read [updating](updating.md) and [backup and restore](backup-restore.md) before you rely on the install.
- Something wrong? [Troubleshooting](troubleshooting.md).
