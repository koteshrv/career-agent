# Contributing to CareerAgent web

Thanks for helping. The overview of the whole project, including the self-host stack, is in the front-door repo: https://github.com/koteshrv/career-agent.

## Where to start

- Bugs: open an issue with steps to reproduce, browser and (for the self-hosted build) the image tag.
- Features: open an issue first and describe the problem you want solved.
- Pull requests: keep them small and focused; one change per PR.

## Development

Node 24 is required (`.node-version`); the tests run TypeScript natively.

```bash
npm ci
npm run dev                          # hosted build against the production API, proxied at /v1
VITE_APP_MODE=selfhosted VITE_API_TARGET=http://localhost:3000 npm run dev # self-hosted build against a local API
VITE_SAAS_MOCK=1 npm run dev         # no API needed: mock account and self-host servers
```

Before opening a PR:

1. `npx tsc -b`, `npm run lint` (warnings exist, errors must not), `npm test` and `npm run build` pass.
2. `npm run build:selfhost` passes if you touched anything shared, and the hosted build behaves as before.
3. UI changes include screenshots in light and dark themes, at desktop and phone width.
4. Anything that crosses the extension bridge keeps the payload clamps in `src/lib/extensionBridge.ts` and the extension's `sanitize.ts` in sync.
5. New third-party origins, scripts or trackers are not accepted in the self-hosted build.

`AGENTS.md` lists the layout, conventions and pitfalls in more detail.

## License

By contributing you agree that your work is licensed under the GNU AGPL-3.0, like the rest of the project.
