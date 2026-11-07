# CLAUDE.md

**Read `AGENTS.md` first** (layout, commands, hard rules, doc-update rule). The notes below are Claude-specific architecture detail and tooling.

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

CareerAgent is an open-source, single-user job search automation platform: it runs locally on your machine, scrapes 1,645 curated, India-heavy company career sites and ATS platforms (`providers.json`), scores each posting against your resume with an LLM, and generates ATS-friendly application materials (cover letter, cold email, tailored LaTeX resume PDF) grounded in your local knowledge base. A companion Chrome extension saves jobs from sites that block server-side syncing (LinkedIn, Naukri, Indeed).

**Before making non-trivial changes, read the fuller docs — this file is deliberately a summary:**
- `CAREERAGENT_MANUAL.md` — full system manual (architecture, every module, DB schema, settings reference). Auto-generated from source; treat source as ground truth if they diverge.
- `docs/agents/DEVELOPER_GUIDE.md` — task-oriented instructions: adding a scraper target, modifying DB models, extending the AI pipeline, Chrome extension conventions, and troubleshooting common failure modes.

## Commands

**Backend** (from repo root, with `venv` activated):
```bash
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
python -m uvicorn backend.main:app --reload   # dev server on :8000
pytest                                         # full suite (testpaths = tests/)
pytest tests/test_ai_agent.py                  # single file
pytest tests/test_ai_agent.py::test_name -v    # single test
```

**Web UI** (from `web/` — vendored from career-agent-web; always build it in selfhosted mode here):
```bash
npm install
VITE_APP_MODE=selfhosted npm run dev     # Vite dev server, proxies /api to :8000
VITE_APP_MODE=selfhosted npm run build   # tsc -b && vite build
npm run lint                             # oxlint
```

**Both at once:** `./scripts/run.sh` from repo root.

**Docker:** `docker compose up -d` (pulls prebuilt GHCR images; see `docker-compose.yml`). Backend build context uses `.dockerignore` to keep secrets/`backend/core/config.json`/`*.db` out of published image layers.

**DB schema changes:** There is no Alembic — SQLAlchemy models in `backend/database/models.py` are the source of truth for new installs (`Base.metadata.create_all` on startup), but existing SQLite databases need a hand-written migration script performing raw `ALTER TABLE`. Always update `backend/database/schemas.py` to match new model columns.

## Architecture

**Layout:** FastAPI backend (`backend/`) + the vendored React/Vite web UI (`web/src/`) + vanilla-JS Chrome MV3 extension (`chrome-extension/`) + `pytest` and `node --test` suites (`tests/`), sharing one local SQLite DB (`.data/jobs.db`). There is no `frontend/` any more — `web/` replaced it.

**Serving the UI:** `web/` is built with `VITE_APP_MODE=selfhosted` into `backend/static/` (the `webbuild` stage of `backend/Dockerfile`) and FastAPI serves it with an SPA fallback at the bottom of `backend/main.py`, so a Docker install gets UI and API on `:8000` from one origin. `AuthMiddleware` only guards `/api/*`, so the static pages are public and the SPA handles its own sign-in. Without `backend/static/index.html` (a plain dev checkout) the mount is a no-op and the UI runs on the Vite dev server instead.

**Crowdsourcing** is opt-in: `Settings.crowdsourcing_enabled` defaults to False and every push path is gated by `crowdsourcing.sharing_enabled()` (only an explicit True counts).

**Single-user model:** CareerAgent runs as a dedicated single-user local application. All multi-tenant user models, tables, and foreign keys have been eliminated. State is managed locally through singleton `Settings`, and authentication is streamlined for the local instance administrator.

**Request flow:** Feature routers live in `backend/routers/*.py` and are mounted onto the shared `app` in `backend/main.py`.

**ATS API Engine (`backend/services/api_engine.py`):** `run_api_sync(db, ...)` reads `providers.json`, filters to active companies, and dispatches targets through `process_universal_api()` (`backend/services/universal_api.py`). It shells out to `node sources/bridge.mjs '<entry JSON>'`, which routes the entry to native ATS modules in `sources/providers/`. For dynamic SPAs (e.g. TCS), it falls back seamlessly to headless Playwright in `sources/fetch-playwright.mjs`.

**Content Processing:** Full job descriptions (the sync's `bulk_evaluate_jobs` and `/api/jobs/{id}/fetch-description`) come from `backend/services/jd_fetcher.py:fetch_jd_two_tier`: platform detail fetcher (`node sources/fetch-detail.mjs`, `sources/detail/*`) → plain HTTP → browser (`sources/fetch-playwright.mjs`), each candidate run through `clean_jd_text` and `backend/services/jd_quality.assess` (same flow as the seeder). `node sources/process-jobs.mjs` then only fingerprints (SimHash), classifies liveness and content-filters the accepted text. Python orchestrates and writes to SQLite (`.data/jobs.db`).

**Sync scope:** with no companies selected, a sync walks `default_sync_companies()` (`backend/services/common.py`): up to 60 companies fitting the saved location prefs/target roles, topped up with `DEFAULT_SYNC_COMPANIES` (India GCCs + product companies). `/api/portals` (list/toggle/bulk/presets) edits the explicit selection.

**Excludes** match whole words/phrases (`common.exclude_matches`; `word:`-prefixed for the Node filters), and an excluded job's `match_reason` is `Excluded: <term>`.

**AI pipeline (`backend/services/ai_agent.py`):**
- `_route_generation()` is the only router; every caller (generation, scoring, resume intake, metadata/URL extraction, playbooks) reaches it through `_generate(prompt, settings)` with `Settings.ai_mode`: `"gemini"` (alias `"cloud_free"`, needs `gemini_api_key`), `"cerebras"` (needs `cerebras_api_key`), `"cli_<name>"` (`claude`, `gemini`, `codex`, `agy`, `copilot`, `opencode`, `qwen`, `grok`, `kimi` — must be on PATH), and `"ollama"` (HTTP `POST {ollama_url}/api/generate` with `ollama_model`). There is no fallback between providers: `ai_config_problem()` names the mode and what is missing, and an unusable mode returns `"Error: ..."`.
- AI logs: INFO carries provider, sizes and timing only; full prompts/outputs are DEBUG with emails/phones redacted (`ai_agent.redact`).
- Tailored resumes are always LaTeX: a `.tex` base keeps its preamble, any other base (`.pdf`/`.md`/`.txt`) fills `prompts/resume_template.tex`.
- Gemini calls go through a model fallback chain with rate limiting (`backend/services/rate_limiter.py`) plus a DB-persisted cooldown (`Settings.model_telemetry`).
- `generate_application_materials()` is an async generator streaming NDJSON (`{"status": ..., "message"|"data": ...}` lines) through `StreamingResponse` — Actor drafts → Critic reviews (must end in `[APPROVED]`/`[REVISION_REQUIRED]`) → Fixer only runs on revision-required.
- RAG grounding (`backend/services/rag_engine.py`) is a local ChromaDB `PersistentClient` at `.data/vector_store/`, queried by `retrieve_relevant_experience()` for top-k chunks used in generation prompts.

**Web UI conventions:** `web/` carries both modes behind one seam — `IS_SELFHOSTED` (`web/src/lib/mode.ts`) is a build-time literal, so the other mode tree-shakes out. In selfhosted mode every call goes through the plain-`fetch` client in `web/src/lib/selfhosted/client.ts` (relative `/api/*` paths, bearer token in `localStorage.authToken`, redirect to `/signin` on 401); `web/src/lib/saas/*` is the hosted path and is not used here. Routes live in `web/src/App.tsx`, pages in `web/src/pages/`, and toasts go through the custom `useToast()` in `web/src/components/ui/toast.tsx`. Treat `web/` as vendored: changes belong upstream in career-agent-web, otherwise the next sync overwrites them.

**Browser extension:** the unified career-agent-extension repo (WXT) is the extension for both hosted and self-host. In self-host mode it logs in at `/api/login`, POSTs LinkedIn/Naukri postings to `/api/jobs/extension/batch` (background chunks through the AI extraction path, `backend/routers/extension.py`) and calls `/api/ai/autofill-map` and `/api/ai/draft-answer` (`backend/routers/ai_extension.py`, on the configured `ai_mode`; keep its `CANONICAL_KEYS` in sync with the extension's `src/lib/ai-client.ts`). `chrome-extension/` (vanilla MV3 Queue button) is deprecated and kept only for existing installs.

**Config & secrets — two tiers, do not conflate them:**
1. *Bootstrap config* (`backend/core/config.json`, or `/app/data/config.json` in Docker, loaded by `backend/core/config.py`; copy `backend/core/config.example.json` to start) — login credentials (default `admin`/`admin` when the file has none), token signing secret, DB URL, log level. File-based, not env vars.
2. *Everything else* — API keys/tokens (`gemini_api_key`, `openai_api_key`, `telegram_bot_token`, etc.) are Settings fields, Fernet-encrypted in the DB (`backend/core/crypto.py`) and transparently decrypted/encrypted by `crud.get_settings()`/`update_settings()`.

<!-- code-review-graph MCP tools -->
## MCP Tools: code-review-graph

**This project has a knowledge graph. Start with the code-review-graph
MCP tools to narrow scope, then read the source.** The graph is cheaper than scanning files and
gives you structural context (callers, dependents, test coverage) that file search cannot.

### When to use graph tools FIRST

- **Exploring code**: `semantic_search_nodes_tool` or `query_graph_tool` instead of Grep
- **Understanding impact**: `get_impact_radius_tool` instead of manually tracing imports
- **Code review**: `detect_changes_tool` + `get_review_context_tool` instead of reading entire files
- **Finding relationships**: `query_graph_tool` with callers_of/callees_of/imports_of/tests_for
- **Architecture questions**: `get_architecture_overview_tool` + `list_communities_tool`

### Verify in the source

- Narrow scope with the graph, then read the source. Do not change code from graph output alone.
- For any non-trivial change, read the implementation and the relevant tests before concluding.
- Verify the exact source when touching behavior, database logic, migrations, retries, fallbacks,
  recovery, or compatibility code.
- When the graph and the source disagree, the source wins. The graph may be stale or may not
  model that relationship.
- An empty graph result can mean "not indexed" or "not statically visible", not "does not exist".

### Key Tools

| Tool | Use when |
| ------ | ---------- |
| `detect_changes_tool` | Reviewing code changes — gives risk-scored analysis |
| `get_review_context_tool` | Need source snippets for review — token-efficient |
| `get_impact_radius_tool` | Understanding blast radius of a change |
| `get_affected_flows_tool` | Finding which execution paths are impacted |
| `query_graph_tool` | Tracing callers, callees, imports, tests, dependencies |
| `semantic_search_nodes_tool` | Finding functions/classes by name or keyword |
| `get_architecture_overview_tool` | Understanding high-level codebase structure |
| `refactor_tool` | Planning renames, finding dead code |

### Workflow

1. The graph auto-updates on file changes (via hooks).
2. Use `detect_changes_tool` for code review.
3. Use `get_affected_flows_tool` to understand impact.
4. Use `query_graph_tool` pattern="tests_for" to check coverage.
<!-- /code-review-graph MCP tools -->
