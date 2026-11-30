---
title: "Security of a self-hosted CareerAgent install"
label: Security
description: "How a self-hosted CareerAgent install is protected: localhost-only binding, host and origin checks, encrypted AI keys, the CLI bridge, and what to do before exposing it to your network."
date: 2026-11-30
updated: 2026-11-30
order: 10
---

## Network exposure

The app has **no login by default** because it listens only on `127.0.0.1`: anyone who can use this computer can use it, and nobody else can reach it. Postgres, Redis and the api are not published to the host at all.

Exposing it (your LAN, a reverse proxy, a tunnel) is an explicit edit of `docker-compose.yml` and then **requires** `SELFHOST_PASSWORD`. For a LAN you also add your host name to `ALLOWED_HOSTS` ([configuration](configuration.md)). Do not put it on the open internet: it is built for one person on a trusted network.

## Request checks

- Requests with a foreign `Host` header are refused (a DNS-rebinding guard).
- State-changing requests need the app's own `Origin` (a CSRF guard) or the extension's token.
- The three CareerAgent containers run with no Linux capabilities, `no-new-privileges`, and a read-only root filesystem, because they parse untrusted input (job pages, PDFs, uploads).

## Secrets

- AI keys are encrypted with a secret kept in the `data` volume. They are never shown again after you save them.
- A backup contains both the encrypted key and its secret, so treat a [backup](backup-restore.md) like a password.
- The extension's token (`cas_...`) can be rotated in Settings → Self-host → Connect extension.

## The CLI bridge

The bridge runs outside Docker, needs a token on every request, switches the built-in CLIs' tools off, and treats job postings as untrusted data. See [AI options](ai-options.md#how-the-bridge-is-locked-down) and [docs/BRIDGE_SECURITY.md](../BRIDGE_SECURITY.md).

## Reporting a vulnerability

Please follow [SECURITY.md](../../SECURITY.md) in the repository. Do not post security reports in public issues.
