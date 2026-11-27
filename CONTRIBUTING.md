# Contributing

This repo is the front door: the compose file, scripts, docs and the CLI bridge. The app itself lives in:

| Repo | What | Stack | License |
|---|---|---|---|
| [career-agent-api](https://github.com/koteshrv/career-agent-api) | API, auth, AI layer, self-host routes and DB schema | Node, Fastify, Postgres | AGPL-3.0 |
| [career-agent-web](https://github.com/koteshrv/career-agent-web) | the web app (`VITE_APP_MODE=selfhosted` for this build) | React, Vite | AGPL-3.0 |
| [career-agent-seeder](https://github.com/koteshrv/career-agent-seeder) | the crawler, board catalog (`providers.json`) and provider layer | Python, Node | AGPL-3.0 |
| [career-agent-extension](https://github.com/koteshrv/career-agent-extension) | Chrome extension: autofill, local-server and BYOK modes | TypeScript, WXT | MIT |

Open issues and PRs where the code is; if unsure, open it here. A board that stopped working, or a company to add,
goes to career-agent-seeder.

## Working on this repo

```bash
node --test bridge/*.test.mjs        # bridge tests, fake CLIs only (Node 18+)
scripts/smoke.sh                     # whole stack built from ../sh-api ../sh-web ../sh-seeder: api and crawler --target selfhost,
                                     # web -f Dockerfile.selfhost (env vars at the top of the script)
SMOKE_IMAGES=pull scripts/smoke.sh   # same against the published :selfhost images
```

- The bridge stays zero-dependency and Node 18 compatible. A new CLI needs its tool-disabling flags verified against
  the real CLI (`--help` and a prompt that asks it to write a file), recorded in docs/BRIDGE_SECURITY.md, and a test.
- Keep README, docs/ and `.env.example` in step with any change to compose, env vars or scripts, in the same PR.
- Never commit `.env`, backups, tokens or anything from a real install.
- By contributing you agree your contribution is licensed under the license of the repo you contribute to.
