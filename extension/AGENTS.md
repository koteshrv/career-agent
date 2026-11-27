# AGENTS.md

CareerAgent browser extension (WXT, Chrome MV3, React side panel): reads the job on the open tab, scores the fit, autofills application forms, saves jobs, tracks applications. Talks to `https://api.careeragent.fyi` (hard-coded `API_HOST` in `wxt.config.ts`; on main there is no self-host mode, only `hosted`/`none` in `src/types/index.ts`). Extension id is pinned by the `key` in `wxt.config.ts`: `plkniphjimejobodnkckdjndalimcicp`.

## Layout
- `entrypoints/background.ts` service worker (API calls, shortcut, dashboard bridge); `content.ts` the autofill script (static on the four ATS hosts, injected on demand elsewhere); `sidepanel/` React UI (Fit card, Save, Autofill, the Resume picker `src/components/ResumePicker.tsx`).
- `src/lib/` bridge (dashboard messages, origin checked), `backend.ts` (token, AI routes), `ai-client.ts`, `jobscan.ts` (one job from every frame), `jobboards.ts` (LinkedIn/Naukri job reader), `autofill/`, `extractors/`, `telemetry.ts`, `storage.ts`.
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
- Manifest permissions (`wxt.config.ts`): `storage`, `activeTab`, `scripting`, `unlimitedStorage`, `sidePanel`; host permissions are the four ATS families, the API host and `https://*/*` + `http://*/*` (decided: the side panel must read the open tab on any company careers page, and Chrome hides the tab URL and blocks injection without it); no `tabs`, no optional hosts, `externally_connectable` exact origins only. Page text leaves the browser only on a user action (Evaluate with AI, Save, Autofill); the free score check sends URL, title, company and location only. Any new permission, host or content-script match needs a justification in `store/LISTING.md` and the README Permissions section in the same commit, and triggers a Web Store review (and an install-warning change for users).
- Never click Submit for the user; never scroll/page/fetch on the user's behalf; no remote code. Never print or commit tokens.
- `description` must stay <= 132 chars (`tests/connect.test.ts`).

## Release
Manual only: Actions > Release > Run workflow with a bump (or push a `v*` tag). It tests, runs `npm version` (commits "release: vX", tags, pushes main), builds the zip + `SHA256SUMS`, makes a GitHub release, and submits to the Web Store only if `CHROME_*` secrets are set. Store listing text/screenshots/privacy answers are edited in the dashboard, not by the API. Latest tag: v1.3.0.

## Gotchas
- Upload resume: an extension PDF flagged `forUploads` wins; with none flagged, autofill downloads the account resume in `careeragent_account_resume` (null: the primary). `save_resume` with a name already stored replaces that copy.
- Reload the extension at chrome://extensions after each build.
- Web Store zip: build it with `npm run zip:store` (STORE_BUILD=1 drops `key`; the store item has its own key and rejects a mismatch: "key field value in the manifest doesn't match the current item"). Unpacked/dev builds keep the pinned `key` (id `plkniph…`), so point the web app at it with localStorage `careeragent_extension_id`; the store build's id is `flinemhgajjplodcfjnplecffnilcnoi`.
- Dev builds have their own id unless the `key` is kept; dev also allows `http://localhost/*` bridge messages.
- Branch `fix/autofill-telemetry` replaces the on-page launcher with the side panel and drops BYOK and the LinkedIn/Naukri job-page content scripts; a LinkedIn feed-post Save button was tried and removed (the new feed carries no post link, and the only ways to get one are the clipboard or LinkedIn's private API, both rejected); do not assume main has it until merged.

## Keeping docs current
Any change to behavior, commands, permissions, data sent, env/secrets or release steps must update AGENTS.md, README.md and (permissions/data) `store/LISTING.md` in the same commit. Record status changes in `career-agent-infra/docs/STATUS.md` (coordinator-owned; propose lines in your report).

## Notion documentation
The system docs live in Notion under "CareerAgent Documentation" (index page id `41a7f194-4091-818c-b7ce-fc1825500324`; page ids are listed in `career-agent-ops/.docs-staging/_publish-ledger.md`, or find them with the Notion search tool). When a change here alters what a page describes, update that Notion page in the same piece of work, not later: this repo's pages are 05b Extension LLD (bridge actions, storage keys, permissions, release) and 05 Web LLD when the bridge contract changes. Edit the existing page in place, keep claims tied to code (`path:line` or marked [INFERRED]/[UNKNOWN]), and set its "Last verified" date. Add a new ADR in page 11 for any decision that replaces an earlier one. If you cannot reach Notion, say so in your report and name the page that is now stale instead of skipping it.

