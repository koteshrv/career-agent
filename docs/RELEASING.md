# Releasing

How versions are released and how the hosted service is built and deployed from this repository. Self-hosters do not
need any of this: see [updating](self-hosting/updating.md).

## What runs where

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push to `main`, pull requests, manual | Runs the checks of every folder the change touches (`api/`, `web/`, `seeder/`, `extension/`); a manual run checks all four. |
| `images.yml` | push to `main` touching `api/`, `web/` or `seeder/`, tag `vX.Y.Z`, manual | Builds the container images (native amd64 and arm64) and pushes them to `ghcr.io/koteshrv/`. |
| `release.yml` | tag `vX.Y.Z` | Creates the GitHub release, its notes taken from that version's `CHANGELOG.md` section. |
| `extension-release.yml` | tag `ext-v*` | Builds the extension zips and attaches them to a GitHub release. No store upload. |
| `smoke.yml` | push to `main`, pull requests | Builds the self-host stack and runs the end-to-end smoke test. |

Third-party actions are pinned to a commit SHA (the version is in the comment next to it). Update them on purpose, not
with a floating tag.

## CI checks per folder

- **api**: `npm run typecheck` and `npm test` on Node 24 with throwaway `pgvector/pgvector:pg16` and `redis:7-alpine`
  service containers. The suite drops and recreates the `public` schema: never point `DATABASE_URL` at a real database.
- **web**: `npm test`, `tsc -b`, `npm run lint`, `npm run build`, `npm run build:selfhost`.
- **seeder**: `pytest` on Python 3.12 and the Node provider tests. Four known failures of each are skipped in `ci.yml`:
  remove a skip when its test is fixed.
- **extension**: `npm run compile`, `npm test`, `npm run build`.

## Images

Every image is tagged with the full 40-character commit SHA, and that tag never moves.

| Image | Every build | Push to `main` | Release `vX.Y.Z` |
|---|---|---|---|
| `career-agent-api` (self-host) | `selfhost-<sha>` | `selfhost-edge` | `selfhost-X.Y.Z`, `selfhost-X.Y`, `selfhost` |
| `career-agent-web` (self-host) | `selfhost-<sha>` | `selfhost-edge` | `selfhost-X.Y.Z`, `selfhost-X.Y`, `selfhost` |
| `career-agent-crawler` (self-host) | `selfhost-<sha>` | `selfhost-edge` | `selfhost-X.Y.Z`, `selfhost-X.Y`, `selfhost` |
| `career-agent-api` (hosted, target `runtime`) | `<sha>` | `edge`, `latest` | `X.Y.Z`, `X.Y`, `latest` |
| `career-agent-api` (LaTeX sandbox, target `latex`) | `latex-<sha>` | `latex-edge`, `latex` | `latex-X.Y.Z`, `latex-X.Y`, `latex` |
| `career-agent-seeder` (hosted pipeline) | `<sha>` | `edge`, `latest` | `X.Y.Z`, `X.Y`, `latest` |

The self-host moving tag `selfhost` follows releases only, so a self-hoster never runs an untested `main`. The hosted
images also move with `main`, because the home server's pipeline scripts pull `career-agent-seeder:latest`; the hosted
API release pins `<sha>`. The images carry the version in `APP_VERSION` (`X.Y.Z` on a release, `<package version>-edge`
otherwise), which `/health` reports.

## Release a version

The server stack (api, web, crawler) has one version, `X.Y.Z`; the extension has its own (`ext-v*` tags, below).

1. Make sure `ci` is green on the commit you release.
2. On a branch: set the new version in `api/package.json` (and `package-lock.json`), `web/package.json`, the
   `CAREERAGENT_VERSION:-X.Y.Z` defaults in `docker-compose.yml`, `CAREERAGENT_VERSION` in `.env.example`, the `--branch`
   in the quickstart (README and `docs/self-hosting/quickstart.md`), and add a section to `CHANGELOG.md`
   (and to `docs/UPGRADING.md` if self-hosters must do anything). Merge it.
3. `git tag -a vX.Y.Z -m "CareerAgent X.Y.Z" && git push origin vX.Y.Z`. `images.yml` publishes the version tags and
   moves `selfhost`; `release.yml` creates the GitHub release with that version's `CHANGELOG.md` section as its notes.
4. Check the release page, and that `docker compose pull` on a clean checkout of the tag fetches `selfhost-X.Y.Z`.

Version numbers follow semantic versioning: a minor bump for features, a patch for fixes, and a note in
`docs/UPGRADING.md` for anything a self-hoster has to do by hand. Before 1.0, a minor bump may also break things.

## Deploy the hosted API

Images are built for every push to `main` that touches `api/`, `web/` or `seeder/`. A commit that touches none of them
(for example docs only) has no image of its own; to deploy such a commit anyway, run `images.yml` by hand on it.

The server never builds. Deploying a commit means making its images local, then pointing the compose file at them:

```bash
SHA=<full 40-character commit>
docker pull ghcr.io/koteshrv/career-agent-api:$SHA
docker pull ghcr.io/koteshrv/career-agent-api:latex-$SHA
# compose reads: image: ghcr.io/koteshrv/career-agent-api:${API_TAG}  and  ...:latex-${API_TAG}
sed -i "s/^API_TAG=.*/API_TAG=$SHA/" .env     # keep a backup of .env first
docker compose up -d --no-deps api latex
curl -fsS https://<your-api-host>/health        # "commit" is the short SHA now running
```

Roll back by putting the previous `API_TAG` back and running the same `up` line. The images are public, so the server
needs no registry login. Check that the commit is green before deploying: the `ci` workflow must have passed for that
exact SHA (`gh run list -w ci.yml -c <sha>`). Back up the database before a release that adds a migration.

Database migrations run when the API starts. Read `api/AGENTS.md` before a release that adds a migration.

## Web deploy

The hosted site builds straight from this repository with Cloudflare Pages' Git integration: production branch `main`,
root directory `web`, build command `npm run build`, output `dist`. Build watch paths include `web/*` and `docs/*`
(the `/docs` pages are built from `docs/self-hosting/`), and preview branches are off, to stay within the free plan's
monthly build quota. A push to `main` that touches `web/` or `docs/` deploys it; to look at a change first, run it locally
(`npm run dev` in `web/`). Deploy the API first when a web change needs it. A build skipped by the watch paths can be
started by hand: Deployments → the commit → Retry deployment.

Build-time settings (`VITE_*`, all optional, see `web/.env.example`) are set as Pages environment variables. They end up in
the page, so none of them is a secret.

## Extension release

1. Bump `version` in `extension/package.json`, merge to `main`.
2. `git tag ext-v<version> && git push origin ext-v<version>`.
3. The workflow checks the tag against `package.json`, runs the tests, builds two zips (a sideload zip that keeps the
   pinned signing key and a store zip without it) plus `SHA256SUMS`, and attaches them to a GitHub release.
4. Upload the store zip to the browser store by hand.

## One-time setup (repository owner)

Names only; set the values in the repository settings.

**Repository settings**

- Actions: allow workflows to read and write packages (`images.yml` uses the built-in `GITHUB_TOKEN`).
- Packages: each existing `career-agent-*` package under the account must list this repository under *Manage Actions
  access* with *Write* (packages first created by another repository do not accept pushes from a new one). Make the
  packages public.

**Variables** (repository variables; a missing one is an empty string, which means the code's default)

- `PUBLISH_IMAGES`: `true` turns on `images.yml`. **Image publishing is off until it is set** (grant package access
  first, see above).
