# Contributing

Thanks for helping. This is a Chrome MV3 extension (WXT, React side panel, TypeScript). Licensed MIT; by contributing you agree your change is under that license.

## Dev loop

```bash
npm ci
npm run dev            # .output/chrome-mv3-dev, load unpacked at chrome://extensions
npx tsc --noEmit -p .  # typecheck
npm test               # node:test suites, no browser needed
npm run build          # production build, .output/chrome-mv3
```

Run all three (`tsc`, `test`, `build`) before opening a pull request; CI does the same.

## Where things live

`README.md` has the layout. The two files to know: `src/lib/mode.ts` (the three modes and where each call goes) and `src/lib/backend.ts` (every network call the panel makes). New AI or account calls go through `routeFor` so each mode answers them, even if the answer is "not available here".

## Rules that tests enforce

- Content scripts (`entrypoints/content.ts`, `src/lib/autofill`, `src/lib/extractors`, `ai-client.ts`, `jobboards.ts`) never import storage, backend, mode, providers or byok: they talk to the background by message.
- Keys and tokens are never exported, bridged, put in a URL, or shown in an error.
- Anonymous stats always go to the hosted API, in every mode, and obey the Settings switch.
- The manifest `description` is at most 132 characters.
- Autofill never clicks Submit.

## Permissions and data

A new permission, host, content-script match or a new kind of data leaving the browser changes the install warning and the Web Store review. Say why in the pull request and update, in the same change, the README (Permissions, Data sent) and `store/LISTING.md`.

## Tests

Add a `node:test` file under `tests/`. `tests/selfhost-stub.helper.ts` is a tiny HTTP stub of the self-host server for local-mode tests; `tests/providers.test.ts` shows how to stub `fetch` for an AI provider. Never put a real key or token in a test or fixture.

## Reporting security problems

Not in an issue: see [SECURITY.md](SECURITY.md).
