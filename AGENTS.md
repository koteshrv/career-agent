# AGENTS.md

CareerAgent monorepo. Top level (MIT): `docker-compose.yml`, `.env.example`, `scripts/`, `bridge/` (host CLI bridge),
`docs/`. App code: `api/`, `web/`, `seeder/` (AGPL-3.0), `extension/` (MIT); read that folder's AGENTS.md before
working in it.

## Commands
```bash
node --test bridge/*.test.mjs                 # bridge tests (fake CLIs on PATH)
docker compose config -q                      # compose file valid
scripts/build.sh                              # images from api/ web/ seeder/ (plain docker build)
scripts/smoke.sh                              # e2e: builds the images, stub AI + fixture boards
```

## Rules
- Compose service names, ports, env and volumes are shared with api/, web/ and seeder/; change them together.
- `127.0.0.1:` binding stays the default; LAN exposure is a documented user edit that requires `SELFHOST_PASSWORD`.
- Bridge: zero dependencies, Node 18+, argv arrays only, prompt on stdin, tools off per CLI (docs/BRIDGE_SECURITY.md),
  never log prompts. Verify flags against the real CLI before marking it tested.
- Any change to behaviour, env, scripts or ports updates the matching `docs/self-hosting/` page (published at careeragent.fyi/docs), README.md, .env.example and docs/ in the same commit.
