# Contributing to Job Tracker Pro

First off, thank you for considering contributing to Job Tracker Pro! It's people like you that make open source such a fantastic community.

## Where to Start

- **Bug Reports:** If you find a bug, please open an issue and include as much detail as possible (steps to reproduce, environment, and error logs).
- **Feature Requests:** Have a great idea for a new feature? Open an issue tagged as `enhancement` and describe what you'd like to see!
- **Pull Requests:** If you want to contribute code, we recommend opening an issue first to discuss the changes you plan to make. 

## Development Setup

The project is split into a **FastAPI backend** and the **vendored Vite + React web UI** in `web/`.

### Running the Backend
1. `cd` into the project root.
2. Create a virtual environment: `python -m venv venv`
3. Activate it: `source venv/bin/activate`
4. Install dependencies: `pip install -r requirements.txt -r requirements-dev.txt`
5. Start the server: `python -m uvicorn backend.main:app --reload`

### Running the Backend Tests
The backend has a `pytest` suite covering core scraper/AI/CRUD logic, and the scrape layer in
`sources/` has `node --test` suites (`tests/providers/`, `tests/detail/`, `tests/universal/`).
Both run in CI and must pass before a Docker image is published.
```bash
pytest
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/universal/*.test.mjs tests/page-text.test.mjs
```

### Running the Web UI
1. `cd web`
2. Install dependencies: `npm install`
3. Start the dev server: `VITE_APP_MODE=selfhosted npm run dev` (selfhosted mode proxies `/api` to the backend on :8000)

`web/` is vendored from [career-agent-web](https://github.com/koteshrv/career-agent-web); UI changes
belong upstream there, or the next sync overwrites them.

Alternatively, you can just run `./scripts/run.sh` from the root directory to spin up both!

## Pull Request Process
1. Fork the repo and create your branch from `main`.
2. Make sure your code lints and builds successfully, and `pytest` passes locally — CI runs
   the same test suite and blocks the Docker image build on failure.
3. If you've changed any APIs, please update the relevant documentation.
4. Issue that pull request!

## Code of Conduct
Please be respectful and constructive when interacting with the community. Harassment or abusive behavior will not be tolerated.
