# AGENTS.md

CareerAgent browser extension (WXT, Chrome MV3, React popup): autofills ATS application forms, saves LinkedIn/Naukri jobs, tracks applications. Talks to `https://api.careeragent.fyi` (hard-coded `API_HOST` in `wxt.config.ts`; on main there is no self-host mode, only `hosted`/`none` in `src/types/index.ts`). Extension id is pinned by the `key` in `wxt.config.ts`: `plkniphjimejobodnkckdjndalimcicp`.

## Layout
- `entrypoints/background.ts` service worker (API calls, shortcut, dashboard bridge); `content.ts` ATS pages (Greenhouse, Lever, Ashby, Workday); `jobboards.content.ts` LinkedIn `/jobs/*` + Naukri Queue button; `linkedin-posts.content.ts` LinkedIn feed "Save post"; `popup/` React UI.
- `src/lib/` bridge (dashboard messages, origin checked), `backend.ts` (token, AI routes), `ai-client.ts`, `gemini.ts` (BYOK), `autofill/`, `extractors/`, `telemetry.ts`, `storage.ts`.
- `tests/` node:test suites + HTML fixtures. `store/LISTING.md` Chrome Web Store text, permission justifications, screenshots. `scripts/verify.mjs` checks an installed build against `SHA256SUMS`.

## Commands (all verified)
```
npm ci
npm run dev            # .output/chrome-mv3-dev, load unpacked
npx tsc --noEmit -p .  # typecheck (npm run compile)
npm test               # tsx --test tests/*.test.ts (~1 min)
npm run build          # .output/chrome-mv3
npm run zip            # .output/*-chrome.zip
```
CI (`.github/workflows/ci.yml`) runs tsc, test, build on every PR/push to main.

## Hard rules
- Auth: the extension token (`cae_...`) is minted by the API, bound to `users.ext_epoch`; sign-out on the web revokes it (401 clears it in `backend.ts`). Do not change token handling without the API repo.
- `CANONICAL_KEYS` in `src/lib/ai-client.ts` must equal `CANONICAL_KEYS` in the self-host repo's `backend/routers/ai_extension.py` (and the API's mapper). Change all together.
- Manifest permissions (`wxt.config.ts`): only `storage`, `activeTab`, `scripting`, `unlimitedStorage`; host permissions limited to the four ATS families + API host; no `tabs`, no optional/wildcard hosts, `externally_connectable` exact origins only. Any new permission, host or content-script match needs a justification in `store/LISTING.md` and the README Permissions section in the same commit, and triggers a Web Store review (and an install-warning change for users).
- Never click Submit for the user; never scroll/page/fetch on the user's behalf; no remote code. Never print or commit tokens or Gemini keys.
- `description` must stay <= 132 chars (`tests/connect.test.ts`).

## Release
Manual only: Actions > Release > Run workflow with a bump (or push a `v*` tag). It tests, runs `npm version` (commits "release: vX", tags, pushes main), builds the zip + `SHA256SUMS`, makes a GitHub release, and submits to the Web Store only if `CHROME_*` secrets are set. Store listing text/screenshots/privacy answers are edited in the dashboard, not by the API. Latest tag: v1.3.0.

## Gotchas
- Reload the extension at chrome://extensions after each build.
- Dev builds have their own id unless the `key` is kept; dev also allows `http://localhost/*` bridge messages.
- Branch `fix/autofill-telemetry` (not merged) reworks the UI (launcher card, drops BYOK); do not assume main has it.

## Keeping docs current
Any change to behavior, commands, permissions, data sent, env/secrets or release steps must update AGENTS.md, README.md and (permissions/data) `store/LISTING.md` in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (coordinator-owned; propose lines in your report).
