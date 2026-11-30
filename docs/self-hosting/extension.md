---
title: "Connect the CareerAgent Chrome extension to your self-hosted server"
label: Chrome extension
description: "Install the CareerAgent Chrome extension, choose Local server, and connect it to your own localhost:8080 install with a token for fit scores, autofill and tracking."
date: 2026-11-30
updated: 2026-11-30
order: 4
---

The CareerAgent Chrome extension reads a job page, scores the fit, autofills the application from your saved answers and tracks it. It fills forms for you to read; you press Submit yourself. It works against your own install in **Local server** mode, so nothing about your applications goes to the hosted service.

## Connect it

1. Install the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/flinemhgajjplodcfjnplecffnilcnoi) and open its Settings.
2. Choose **Local server**.
3. Enter the URL `http://localhost:8080` (no trailing path) and the token from CareerAgent → Settings → Self-host → **Connect extension**. The token looks like `cas_...`.
4. Chrome asks for permission to reach `localhost:8080` at that moment. Allow it.
5. Press *Test connection*. It should turn green.

If you changed `CAREERAGENT_PORT`, use that port in the URL. The AI calls the extension makes (form mapping, answers to open questions, fit scores) go through your server and use the AI you set up in [AI options](ai-options.md).

## Rotate the token

If the token leaks, rotate it in the same Settings card. The extension then needs the new token. You can also pin your own with `SELFHOST_TOKEN` in `.env` ([configuration](configuration.md#environment-variables)).

## Own-key mode and what is sent

The extension has two other modes: the hosted cloud account, and **own key**, where it talks to an AI provider directly with your key. In every mode it can send anonymous stats to the hosted stats API; see [telemetry](telemetry.md) for what and how to turn it off. The full per-mode list is in the [extension README](../../extension/README.md#data-sent).

## If it does not connect

See [troubleshooting](troubleshooting.md#the-extension-cannot-connect).
