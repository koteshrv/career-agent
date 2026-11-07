# AGENTS.md

Single source of agent instructions for this repo. `CLAUDE.md` and `GEMINI.md` point here.

## What this is
CareerAgent self-host: a single-user, local job-search app. FastAPI backend + vendored React UI + Node scrape layer, one SQLite DB. Part of the CareerAgent family (hosted API/web/infra/ops/extension/seeder live in sibling repos under `~/`); this repo is parked for new features (since 2026-10-18) but kept in sync with the provider layer.

## Layout
- `backend/` FastAPI app (`main.py`, `routers/`, `services/`, `database/models.py` + `schemas.py`, `core/`); Dockerfile in `backend/`.
- `web/` vendored UI from career-agent-web; build with `VITE_APP_MODE=selfhosted`. Change UI upstream, not here.
- `sources/` Node scrape layer (`bridge.mjs`, `providers/`, `detail/`, `fetch-*.mjs`). Also lives in career-agent-seeder: diff both ways before syncing either.
- `providers.json` 1,645 curated companies. `prompts/` LLM prompts and the LaTeX resume template.
- `chrome-extension/` deprecated MV3 Queue button; the real extension is career-agent-extension.
- `tests/` pytest (`test_*.py`) and `node --test` suites (`providers/`, `detail/`, `universal/`).
- `docs/` see `docs/README.md`. `CAREERAGENT_MANUAL.md` full manual (source wins if it diverges).

## Commands
```bash
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
python -m uvicorn backend.main:app --reload        # :8000
pytest                                              # tests/ (pytest.ini)
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/universal/*.test.mjs tests/page-text.test.mjs
cd web && npm install && npm run lint && VITE_APP_MODE=selfhosted npm run build
./scripts/run.sh                                    # backend + web dev
docker compose up -d                                # prebuilt GHCR images
```
CI (`.github/workflows/`) runs pytest and the node tests, then publishes Docker images on main. Deploy = push to main; there is no other deploy step.

## Hard rules
- No Alembic. Model changes in `backend/database/models.py` cover new installs only; existing SQLite DBs need a hand-written raw `ALTER TABLE` script. Update `schemas.py` too.
- Never commit secrets, `.env`, `backend/core/config.json`, `*.db`, `.data/`. API keys are Fernet-encrypted Settings fields, not env vars.
- Crowdsourcing stays opt-in (`crowdsourcing.sharing_enabled()`).
- AI has no cross-provider fallback; keep it that way (`ai_config_problem()` reports what is missing).
- Tests must not touch a real DB; they use temp SQLite via `tests/conftest.py`.
- Never force-push; batch web/UI changes upstream.

## Gotchas
- `sources/node_modules` is untracked; run `npm install` in `sources/` (Docker does it).
- `backend/static/` is a build output (ignored); absent in a dev checkout.
- Exclude matching is whole-word (`common.exclude_matches`).
- Further task recipes: `docs/agents/DEVELOPER_GUIDE.md`; architecture detail: `CLAUDE.md`.

## Keeping docs current
Any change to behavior, commands, schema, env/config, deploy steps or architecture MUST update this file and the relevant `docs/` file in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (coordinator-owned; propose lines to the coordinator rather than editing).
