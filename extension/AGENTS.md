# AGENTS.md

CareerAgent browser extension (WXT, Chrome MV3, React side panel): reads the job on the open tab, scores the fit, autofills application forms, saves jobs, tracks applications. Three modes (1.7.0), chosen at the top of Settings and decided in one place, `src/lib/mode.ts`: `cloud` (the hosted API at `https://api.careeragent.fyi`, unchanged), `local` (a self-hosted CareerAgent server, default `http://localhost:8080`, token `cas_…`, same `/v1` routes, connection test `GET /v1/selfhost/status`) and `byok` (no server: the extension calls Gemini, Anthropic or an OpenAI-compatible endpoint directly from the service worker). The cloud sign-in (`Connection`, `hosted`/`none` in `src/types/index.ts`) and the mode config are separate storage keys. Extension id is pinned by the `key` in `wxt.config.ts`: `plkniphjimejobodnkckdjndalimcicp`.

## Layout
- `entrypoints/background.ts` service worker (API calls, shortcut, dashboard bridge); `content.ts` the autofill script (static on the four ATS hosts, injected on demand elsewhere); `sidepanel/` React UI (Fit card, Save, Autofill, the Resume picker `src/components/ResumePicker.tsx`).
- `src/lib/` bridge (dashboard messages, origin checked), `mode.ts` (modes, `routeFor(op, cfg, conn)` = where each call goes, permission requests), `hosts.ts` (CSP connect-src hosts), `providers.ts` (Gemini/Anthropic/OpenAI-compatible request builders, key redaction), `byok.ts` (own-key mapping and drafts), `modetest.ts` (Settings connection test), `backend.ts` (token, AI routes, all calls through `routeFor`), `ai-client.ts`, `jobscan.ts` (one job from every frame), `jobboards.ts` (LinkedIn/Naukri job reader), `autofill/`, `extractors/`, `telemetry.ts`, `storage.ts`.
- `tests/` node:test suites + HTML fixtures. `store/LISTING.md` Chrome Web Store text, permission justifications, screenshots. `scripts/verify.mjs` checks an installed build against `SHA256SUMS`.

## Commands (all verified)
```
npm ci
npm run dev            # .output/chrome-mv3-dev, load unpacked
npx tsc --noEmit -p .  # typecheck (npm run compile)
npm test               # tsx --test tests/*.test.ts (includes a real-HTTP stub of the self-host server)
npm run build          # .output/chrome-mv3
npm run zip            # .output/*-chrome.zip
npm run zip:store      # Web Store zip (no `key`)
```
CI (`.github/workflows/ci.yml`) runs tsc, test, build on every PR/push to main.

## Hard rules
- Auth: the extension token (`cae_...`) is minted by the API, bound to `users.ext_epoch`; sign-out on the web revokes it (401 clears it in `backend.ts`). Do not change token handling without the API repo. The local-server token (`cas_...`) and the BYOK key are kept in `careeragent_mode` (storage key `KEYS.mode`), never exported, never in a bridge reply (`ping` names the mode only), never in a URL or an error text (`redact` in `providers.ts`). Plain `http` base URLs are accepted for localhost/127.0.0.1 only.
- All network calls go through `routeFor` (`mode.ts`). A new AI or account op gets an answer in all three modes (even `NOT_SUPPORTED` with a plain reason). Anonymous stats (`op: 'stats'`) always go to the hosted API, in every mode, and obey the Settings switch.
- `CANONICAL_KEYS` in `src/lib/ai-client.ts` must equal the server's mapper (hosted API and the self-host server). Change all together. `byok.ts` uses the same keys for its prompt.
- Content scripts never import storage, backend, mode, providers, byok or modetest (`tests/bridge.test.ts`).
- Manifest permissions (`wxt.config.ts`): `storage`, `activeTab`, `scripting`, `unlimitedStorage`, `sidePanel`; host permissions are the four ATS families, the API host and `https://*/*` + `http://*/*` (decided: the side panel must read the open tab on any company careers page, and Chrome hides the tab URL and blocks injection without it); `optional_host_permissions` are `http://localhost/*`, `http://127.0.0.1/*`, `https://*/*`, requested in Settings when the user picks local or own-key mode (a no-op prompt today because of the install-time grant); no `tabs`; `externally_connectable` exact origins only. The CSP `connect-src` (built from `src/lib/hosts.ts`) is the real limit on where extension pages may call: the API host, localhost, and the named providers; add a provider there and in `PROVIDERS` (`mode.ts`) together. Page text leaves the browser only on a user action (Evaluate with AI, Save, Autofill); the free score check sends URL, title, company and location only. Any new permission, host or content-script match needs a justification in `store/LISTING.md` and the README Permissions section in the same commit, and triggers a Web Store review (and an install-warning change for users).
- Never click Submit for the user; never scroll/page/fetch on the user's behalf; no remote code. Never print or commit tokens.
- `description` must stay <= 132 chars (`tests/connect.test.ts`).

## Release
Manual only: Actions > Release > Run workflow with a bump (or push a `v*` tag). It tests, runs `npm version` (commits "release: vX", tags, pushes main), builds the zip + `SHA256SUMS`, makes a GitHub release, and submits to the Web Store only if `CHROME_*` secrets are set. Store listing text/screenshots/privacy answers are edited in the dashboard, not by the API. 

## Gotchas
- Upload resume: an extension PDF flagged `forUploads` wins; with none flagged, autofill downloads the account resume in `careeragent_account_resume` (null: the primary). `save_resume` with a name already stored replaces that copy.
- Reload the extension at chrome://extensions after each build.
- Web Store zip: build it with `npm run zip:store` (STORE_BUILD=1 drops `key`; the store item has its own key and rejects a mismatch: "key field value in the manifest doesn't match the current item"). Unpacked/dev builds keep the pinned `key` (id `plkniph…`), so point the web app at it with localStorage `careeragent_extension_id`; the store build's id is `flinemhgajjplodcfjnplecffnilcnoi`.
- Dev builds have their own id unless the `key` is kept; dev also allows `http://localhost/*` bridge messages.
- A self-hosted web app on localhost cannot message the extension (the bridge origins are the production ones), so local and own-key modes have a profile/resume editor in Settings instead.

## Keeping docs current
Any change to behavior, commands, permissions, data sent, env/secrets or release steps must update AGENTS.md, README.md and (permissions/data) `store/LISTING.md` in the same commit.
