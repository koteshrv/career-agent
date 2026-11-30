# Releasing

How the hosted service is built and deployed from this repository. Self-hosters do not need any of this: see the root
README.

## What runs where

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push to `main`, pull requests, manual | Runs the checks of every folder the change touches (`api/`, `web/`, `seeder/`, `extension/`); a manual run checks all four. |
| `images.yml` | push to `main` touching `api/`, `web/` or `seeder/`, manual | Builds the container images (native amd64 and arm64) and pushes them to `ghcr.io/koteshrv/`. |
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

| Image | Tags |
|---|---|
| `career-agent-api` (hosted, target `runtime`) | `<sha>`, `latest` |
| `career-agent-api` (LaTeX sandbox, target `latex`) | `latex-<sha>`, `latex` |
| `career-agent-seeder` (hosted pipeline) | `<sha>`, `latest` |
| `career-agent-api` (self-host) | `selfhost-<sha>`, `selfhost` |
| `career-agent-web` (self-host) | `selfhost-<sha>`, `selfhost` |
| `career-agent-crawler` (self-host) | `selfhost-<sha>`, `selfhost` |

`latest`, `latex` and `selfhost` move only on pushes to `main`. A manual run of `images.yml` on another branch pushes
only the SHA tags. Both architectures are in every tag.

Images are built for every push to `main` that touches `api/`, `web/` or `seeder/`. A commit that touches none of them
(for example docs only) has no image of its own; to deploy such a commit anyway, run `images.yml` by hand on it.

### Pulling a SHA-tagged image on the server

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
exact SHA (`gh run list -w ci.yml -c <sha>`).

Database migrations run when the API starts. Read `api/AGENTS.md` before a release that adds a migration.

## Web deploy

The hosted site builds straight from this repository with Cloudflare Pages' Git integration: production branch `main`,
root directory `web`, build command `npm run build`, output `dist`, build watch paths `web/*`. A push to `main` that touches
`web/` deploys it, and every other branch gets a preview URL. Deploy the API first when a web change needs it.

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
