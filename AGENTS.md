# AGENTS.md

CareerAgent self-host front door (MIT): `docker-compose.yml`, `.env.example`, `scripts/`, `bridge/` (host CLI bridge),
`docs/`. The app code lives in sibling repos (CONTRIBUTING.md); the old Python app is on branch `legacy-python`.

## Commands
```bash
node --test bridge/*.test.mjs                 # bridge tests (fake CLIs on PATH)
docker compose config -q                      # compose file valid
scripts/smoke.sh                              # e2e: builds images from API_DIR/WEB_DIR/SEEDER_DIR, stub AI + fixture boards
```

## Rules
- Compose service names, images, ports, env and volumes are shared with the images; change them only together with
  the api/web/seeder repos.
- `127.0.0.1:` binding stays the default; LAN exposure is a documented user edit that requires `SELFHOST_PASSWORD`.
- Bridge: zero dependencies, Node 18+, argv arrays only, prompt on stdin, tools off per CLI (docs/BRIDGE_SECURITY.md),
  never log prompts. Verify flags against the real CLI before marking it tested.
- Any change to behaviour, env, scripts or ports updates README.md, .env.example and docs/ in the same commit.
