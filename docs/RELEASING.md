# Releasing

How the hosted service is built and deployed from this repository. Self-hosters do not need any of this: see the root
README.

## What runs where

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push to `main`, pull requests, manual | Runs the checks of every folder the change touches (`api/`, `web/`, `seeder/`, `extension/`); a manual run checks all four. |
| `images.yml` | push to `main` touching `api/`, `web/` or `seeder/`, manual | Builds the container images (native amd64 and arm64) and pushes them to `ghcr.io/koteshrv/`. |
| `web-deploy.yml` | push to `main` touching `web/`, manual | Builds `web/` and uploads it to Cloudflare Pages. |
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

`web-deploy.yml` builds `web/` with `npm run build` and runs `wrangler pages deploy` (wrangler version pinned in the
workflow). A push to `main` deploys to production through the GitHub Environment `production`; require a reviewer on that
environment if each deploy should need a click. Deploy the API first when a web change needs it.

To try a change first, run the workflow by hand with target `staging`: it uploads a preview deployment on the branch
alias `staging` (`https://staging.<pages-project>.pages.dev`) and does not touch production. A preview is a different
site from the production domain, so sign-in cookies do not flow there; use it to look at pages, not to test accounts.

Cloudflare Pages cannot receive `wrangler` uploads for a project that is connected to a Git repository. Create the
project as a Direct Upload project (`wrangler pages project create <name> --production-branch main`), then move the
custom domain to it in the Cloudflare dashboard. The default `*.pages.dev` address of the new project must also be
marked `noindex` in `web/public/_headers`.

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

**Environments**

- `production`: required reviewers (recommended); holds the Cloudflare secrets below.
- `staging`: no reviewers needed; holds its own copy of the Cloudflare secrets (or the same values).

**Secrets** (in each of the two environments, or as repository secrets)

- `CLOUDFLARE_API_TOKEN`: token allowed to edit Cloudflare Pages, with no client IP restriction (GitHub's runners use
  changing addresses).
- `CLOUDFLARE_ACCOUNT_ID`

**Variables** (repository variables; a missing one is an empty string, which means the code's default)

- `CF_PAGES_PROJECT`: name of the Cloudflare Pages project. **The web deploy is off until it is set.** A project
  connected to a Git repository may refuse direct uploads: deploy to a new Direct Upload project and move the custom
  domain to it at cutover.
- `PUBLISH_IMAGES`: `true` turns on `images.yml`. **Image publishing is off until it is set** (grant package access
  first, see above).
- `VITE_API_BASE_URL`, `VITE_SITE_URL`, `VITE_EXTENSION_ID`, `VITE_EXTENSION_STORE_URL`, `VITE_TURNSTILE_SITE_KEY`,
  `VITE_CF_ANALYTICS_TOKEN`, `VITE_GSC_TOKEN`: build-time settings of the public web app, as described in
  `web/.env.example`. They are baked into the page, so they are not secrets.
