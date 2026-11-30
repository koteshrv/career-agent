# Contributing

Everything is in this one repo (layout and licenses: [README](README.md)). Each folder has its own CONTRIBUTING.md
and AGENTS.md with its commands and rules. A board that stopped working, or a company to add: open an issue, or send
an adapter in `seeder/sources/`.

## Top level

```bash
node --test bridge/*.test.mjs        # bridge tests, fake CLIs only (Node 18+)
scripts/build.sh                     # the three images from api/, web/, seeder/ (plain docker build, no buildx)
scripts/smoke.sh                     # whole stack: builds them, stub AI + fixture boards, asserts, tears down
```

- The bridge stays zero-dependency and Node 18 compatible. A new CLI needs its tool-disabling flags verified against
  the real CLI (`--help` and a prompt that asks it to write a file), recorded in docs/BRIDGE_SECURITY.md, and a test.
- Keep `docs/self-hosting/` (the self-hosting guide, also published at careeragent.fyi/docs), README and `.env.example` in step with any change to compose, env vars or scripts, in the same PR.
- Never commit `.env`, backups, tokens or anything from a real install.
- By contributing you agree your contribution is licensed under the license of the folder you contribute to.
