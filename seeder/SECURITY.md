# Security

Please report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on this repository
(a private security advisory). Do not open a public issue for them. You will get an answer within a week; a fix and a
coordinated disclosure date follow from there.

## What is in scope

This repository crawls public job boards for the hosted careeragent.fyi pipeline and for every self-hosted CareerAgent.
Reports that matter most:

- **Server-side request forgery** through a provider adapter: a board entry, a listing or a redirect that makes the crawler
  request a private, loopback or cloud-metadata address (`sources/providers/_http.mjs`, `_ip-guard.mjs`, the per-adapter
  host allowlists; the Python page fetch's `fetcher/ip_guard.py`).
- **Code or command execution from data**: a catalog entry (bundled, or downloaded from `CATALOG_URL`), a listing or a page
  that runs a command or loads code. `local-parser` entries and `parser` blocks are rejected by `selfhost_runner.py`,
  and a downloaded catalog cannot re-point a board the user selected.
- **Injection into the database** through job fields, or a crawler writing outside the tables it owns.
- Anything that makes the self-host crawler send a person's data anywhere: it sends nothing but its board requests.

Out of scope: rate limiting or blocking by the job boards themselves, and findings that need control of the machine's own
environment variables (for example `CAREERAGENT_FIXTURE_ORIGIN`, a test-only switch).

## Supported versions

The latest commit on `main` and the latest `ghcr.io/koteshrv/career-agent-seeder:selfhost` image.
