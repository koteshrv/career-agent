---
title: "Choose an AI for self-hosted CareerAgent: API keys, local models and CLI subscriptions"
label: AI options
description: "Connect CareerAgent to Gemini, OpenAI-compatible APIs, Anthropic, a local model such as Ollama or LM Studio, or the Claude Code or Antigravity CLI you already pay for, through the CLI bridge."
date: 2026-11-30
updated: 2026-11-30
order: 3
---

CareerAgent uses an AI for match scores, tailored resumes, cover letters and chat. You bring your own. Set it in **Settings → Self-host → AI** (or in the first-run wizard). One provider is active at a time. With none, AI buttons say "Add an AI key in Settings" and the rest of the app works as usual.

| Option | What you enter | Notes |
|---|---|---|
| **Gemini API key** | key from <https://aistudio.google.com/apikey>, model | Google's free tier is enough for one person. |
| **OpenAI-compatible** | base URL, key, model | OpenAI, OpenRouter, Groq, or a local model: Ollama `http://host.docker.internal:11434/v1`, LM Studio `http://host.docker.internal:1234/v1`. |
| **Anthropic API key** | key, model | |
| **Your AI CLI subscription** | via the [bridge](#use-your-cli-subscription-the-bridge) | Uses Claude Code or Antigravity, already signed in on this computer. Other CLIs are opt-in. |

Use **Test** after you save: it makes one real call and tells you what failed. Keys are encrypted at rest (AES-256-GCM, with a secret kept in the `data` volume) and are never shown again after you save them.

The api runs in Docker, so `localhost` in a base URL means the container itself. A model server on your computer is reached as `host.docker.internal` (compose maps it to the host).

## Local models

Run Ollama or LM Studio on your computer, choose **OpenAI-compatible**, and enter the base URL above (ending in `/v1`), the model name, and any non-empty key if the server wants one. Local models are slower and weaker than hosted ones; each AI call times out after 120 seconds.

## Optional: enrichment and embeddings

Settings → Self-host → *Enrichment and embeddings* adds two optional features, both off by default. *Enrichment* makes one AI call per job to fill in its skills, category and seniority (capped per day so a big crawl cannot spend a paid key). *Embeddings* improves ranking with a vector model. Both use your configured AI, so leave them off if you pay per call.

## Use your CLI subscription: the bridge

`bridge/bridge.mjs` is a small script (no dependencies, Node 18 or newer) that runs **on your computer, outside Docker**. It offers an OpenAI-compatible endpoint backed by the AI CLIs you have installed and signed in to. Claude Code and Antigravity are built in.

```bash
node bridge/bridge.mjs
```

On the first run it prints the base URL, a key and a link:

```text
CareerAgent CLI bridge 0.1.0 listening on 127.0.0.1:8765, 172.17.0.1:8765
models: claude-cli (/home/you/.local/bin/claude)
  Base URL  http://host.docker.internal:8765/v1
  API key   cab_...          (printed only the first time; later: node bridge/bridge.mjs --show-token)
  Model     claude-cli
Or open this link: it fills in the key for you
  http://localhost:8080/settings#bridge_key=cab_...
```

Open the link, or go to Settings → Self-host → AI → **My CLI subscription** and paste the key. That choice shows "Bridge found on this computer" while the bridge runs (the api checks only `http://host.docker.internal:8765`), otherwise the command to start it. The link carries the key after the `#`, which the browser never sends to a server; the app reads it once and removes it from the address bar and the history. Do not share the link.

Keep the bridge running while you use AI features: a terminal tab, `tmux`, or a user service.

| CLI | Model name | Status | How its tools are switched off |
|---|---|---|---|
| Claude Code (`claude`) | `claude-cli` | tested (2.1.x) | `--tools=` (no built-in tools), `--strict-mcp-config` (no MCP), `--safe-mode`, `--permission-mode dontAsk` |
| Antigravity (`agy`) | `agy-cli` | tested (1.5.x) | a deny-every-tool `PreToolUse` hook in the run directory, `--sandbox` |
| Gemini CLI, Codex, anything else | `<name>-cli` | **opt-in, at your own risk** | not switched off by the bridge. Set `BRIDGE_CMD_<NAME>='["cmd","arg"]'` (prompt on stdin, answer on stdout) and `BRIDGE_ENV_<NAME>='AUTH_VAR,...'` for the variables it needs. |

Gemini CLI and Codex are not built in on purpose. Codex's `--sandbox read-only` still lets its shell read your files, and Gemini CLI's tool exclusion is unverified, so a job posting with a prompt injection could make them put your SSH keys or tokens into a cover letter. If you add one anyway, the bridge prints a warning at start. The flags to start from are in [docs/BRIDGE_SECURITY.md](../BRIDGE_SECURITY.md).

Options: `node bridge/bridge.mjs --help`. Environment: `BRIDGE_PORT` (8765), `BRIDGE_HOSTS`, `BRIDGE_TOKEN`, `BRIDGE_TIMEOUT_MS` (180000), `BRIDGE_CONCURRENCY` (2). Flags: `--show-token`, `--rotate-token`.

> **Subscription terms.** Use only your own installed CLI, signed in with your own account, for your own use. Do not share a bridge with other people or run it as a service for others. Check your provider's terms: some subscriptions do not allow automated or programmatic use, and some count it against your limits.

### How the bridge is locked down

The bridge needs a token on every request, listens only on loopback and the Docker bridge address, accepts only loopback and Docker-network peers, and refuses browser requests. It runs each CLI with no shell, in an empty temporary directory, with a minimal environment (`PATH`, `HOME`, locale, proxy and that CLI's own sign-in variables, nothing else), at most 2 at once, with a 3-minute timeout, and never logs prompts.

Job postings are untrusted text (anyone can write one). The prompt marks them as data, and the built-in CLIs run with their tools switched off by their own flags, which limits what a prompt injection can do. That protection is only as good as each CLI honouring those flags, so re-check after CLI upgrades. Details: [docs/BRIDGE_SECURITY.md](../BRIDGE_SECURITY.md).

### Bridge troubleshooting

See [troubleshooting](troubleshooting.md#the-ai-test-fails-with-the-bridge) for firewall, Docker-network and timeout problems.
